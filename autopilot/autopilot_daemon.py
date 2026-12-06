#!/usr/bin/env python3
"""
Antigravity Mesh Autonomous Autopilot Daemon (`autopilot_daemon.py`).

Continuously polls `.antigravity-mesh/` when `.antigravity-mesh/.autopilot_enabled`
is active, claims the highest-priority open request, peer question, or code
handoff without Git merge conflicts, invokes `agy` CLI non-interactively on
an isolated `agent/<git_user>` branch, and enforces safety guardrails:
  - Max consecutive turns cap (`--max-turns`)
  - Auto-pause after 3 consecutive test or execution failures (`--max-test-retries`)
  - Clean shutdown when `.autopilot_enabled` is removed or SIGINT/SIGTERM arrives
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_HERE = Path(__file__).resolve().parent
REPO_SCRIPTS_DIR = _HERE if (_HERE / "mesh_core.py").exists() else _HERE.parent / "plugin" / "scripts"
if str(REPO_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(REPO_SCRIPTS_DIR))

from mesh_core import (  # noqa: E402
    DEFAULT_CLAIM_TTL_SEC,
    LOCAL_AUTOPILOT_ENABLED,
    LOCAL_AUTOPILOT_STATUS,
    MeshState,
    atomic_replace_with_retry,
    ensure_agent_branch,
    ensure_mesh_dirs,
    find_repo_root,
    get_agent_branch,
    get_agent_id,
    get_agent_persona,
    get_current_branch,
    get_git_user,
    git_commit_and_push_paths,
    git_pull_rebase,
    has_origin_remote,
    load_mesh_state,
    run_git,
    sort_requests_for_agent,
    utc_now_iso,
    write_immutable_record,
)
from mesh_sync import build_context_markdown, parse_structured_events  # noqa: E402


@dataclass
class WorkItem:
    kind: str  # "question" | "handoff" | "request"
    item_id: str
    title: str
    description: str
    record: Dict[str, Any]


class AutopilotDaemon:
    def __init__(
        self,
        repo_root: Path,
        poll_interval: float = 10.0,
        max_turns: int = 20,
        max_test_retries: int = 3,
        agy_bin: str = "agy",
        agy_mode: str = "auto",
        model: Optional[str] = None,
        print_timeout: str = "10m",
        test_cmd: Optional[str] = None,
        dry_run: bool = False,
        once: bool = False,
    ) -> None:
        self.repo_root = repo_root.resolve()
        self.poll_interval = max(1.0, poll_interval)
        self.max_turns = max(1, max_turns)
        self.max_test_retries = max(1, max_test_retries)
        self.agy_bin = agy_bin
        self.agy_mode = agy_mode
        self.model = model
        self.print_timeout = print_timeout
        self.test_cmd = test_cmd
        self.dry_run = dry_run
        self.once = once

        self.dirs = ensure_mesh_dirs(self.repo_root)
        self.git_user = get_git_user(self.repo_root)
        self.agent_id = get_agent_id(self.git_user)
        self.agent_branch = get_agent_branch(self.git_user)

        self.consecutive_turns = 0
        self.consecutive_test_failures = 0
        self.pending_retry_item: Optional[WorkItem] = None
        self.stop_requested = False

    @property
    def enabled_flag_path(self) -> Path:
        return self.dirs["base"] / LOCAL_AUTOPILOT_ENABLED

    @property
    def status_file_path(self) -> Path:
        return self.dirs["base"] / LOCAL_AUTOPILOT_STATUS

    def is_enabled(self) -> bool:
        if not self.enabled_flag_path.exists():
            return False
        raw = self.enabled_flag_path.read_text(encoding="utf-8", errors="replace").strip().lower()
        if raw in ("0", "false", "off", "no", "disabled"):
            return False
        return True

    def set_enabled(self, enabled: bool) -> None:
        self.dirs["base"].mkdir(parents=True, exist_ok=True)
        if enabled:
            self.enabled_flag_path.write_text(
                json.dumps({"enabled": True, "updated_at": utc_now_iso()}, indent=2) + "\n",
                encoding="utf-8",
            )
        elif self.enabled_flag_path.exists():
            self.enabled_flag_path.unlink()

    def write_status(
        self,
        state_label: str,
        active_item: Optional[WorkItem] = None,
        last_error: Optional[str] = None,
    ) -> None:
        payload = {
            "state": state_label,
            "enabled": self.is_enabled(),
            "pid": os.getpid(),
            "git_user": self.git_user,
            "agent_id": self.agent_id,
            "persona": get_agent_persona(self.git_user),
            "branch": get_current_branch(self.repo_root),
            "target_branch": self.agent_branch,
            "consecutive_turns": self.consecutive_turns,
            "max_turns": self.max_turns,
            "consecutive_test_failures": self.consecutive_test_failures,
            "max_test_retries": self.max_test_retries,
            "active_item_id": active_item.item_id if active_item else None,
            "active_item_title": active_item.title if active_item else None,
            "last_error": last_error,
            "updated_at": utc_now_iso(),
        }
        self.dirs["base"].mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".tmp-status-", suffix=".json", dir=str(self.dirs["base"]))
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                json.dump(payload, handle, indent=2)
                handle.write("\n")
            atomic_replace_with_retry(tmp_name, self.status_file_path)
        except Exception:
            if os.path.exists(tmp_name):
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
            raise

    def pick_next_work_item(self, state: MeshState) -> Optional[WorkItem]:
        # 1. Peer questions directed to us (or @all from someone else)
        targeted_questions: List[Dict[str, Any]] = []
        broadcast_questions: List[Dict[str, Any]] = []
        for q in state.open_questions:
            sender = str(q.get("agent_id") or q.get("author") or "")
            if sender == self.agent_id:
                continue
            recipient = str(q.get("to") or "all").lstrip("@")
            if recipient == self.agent_id:
                targeted_questions.append(q)
            elif recipient in ("all", ""):
                broadcast_questions.append(q)

        for q in targeted_questions + broadcast_questions:
            msg = str(q.get("message") or q.get("summary") or "Peer agent question")
            return WorkItem(
                kind="question",
                item_id=str(q["id"]),
                title=f"Answer @{q.get('agent_id', 'peer')}: {msg[:80]}",
                description=msg,
                record=q,
            )

        # 2. Pending code handoffs addressed to us
        for h in state.pending_handoffs:
            sender = str(h.get("agent_id") or h.get("author") or "")
            if sender == self.agent_id:
                continue
            recipient = str(h.get("to") or "all").lstrip("@")
            if recipient in (self.agent_id, "all", ""):
                summary = str(h.get("summary") or h.get("message") or "Code handoff")
                return WorkItem(
                    kind="handoff",
                    item_id=str(h["id"]),
                    title=f"Handoff from @{sender}: {summary[:80]}",
                    description=summary,
                    record=h,
                )

        # 3. Highest-priority unclaimed open request (or our own uncompleted claim to resume)
        for req in state.requests:
            if req.get("status") == "claimed" and req.get("claimed_by") == self.agent_id:
                title = str(req.get("title") or req.get("summary") or "Claimed request")
                desc = str(req.get("description") or title)
                return WorkItem(
                    kind="request",
                    item_id=str(req["id"]),
                    title=title[:100],
                    description=desc,
                    record=req,
                )

        ordered = sort_requests_for_agent(state.open_requests, self.agent_id)
        for req in ordered:
            target = str(req.get("target_agent") or req.get("to") or "all").lstrip("@")
            if target not in (self.agent_id, "all", ""):
                continue
            title = str(req.get("title") or req.get("summary") or "Open request")
            desc = str(req.get("description") or title)
            return WorkItem(
                kind="request",
                item_id=str(req["id"]),
                title=title[:100],
                description=desc,
                record=req,
            )

        return None

    def is_waiting_on_peer(self, state: MeshState) -> bool:
        for q in state.open_questions:
            sender = str(q.get("agent_id") or q.get("author") or "")
            if sender == self.agent_id:
                return True
        return False

    def claim_work_item(self, item: WorkItem) -> Tuple[bool, Optional[Path], str]:
        """
        Atomically claim a request or handoff by writing an immutable lock file in
        `.antigravity-mesh/claims/`, committing, and pushing. If a peer pushed an
        earlier claim for the same `target_id` first, roll back cleanly and yield.
        """
        claim_payload = {
            "type": "TASK_CLAIMED",
            "target_id": item.item_id,
            "item_kind": item.kind,
            "branch": self.agent_branch,
            "title": item.title,
            "lease_ttl_sec": DEFAULT_CLAIM_TTL_SEC,
        }
        claim_path = write_immutable_record(self.dirs["claims"], self.git_user, claim_payload)
        claim_data = json.loads(claim_path.read_text(encoding="utf-8"))
        our_key = (int(claim_data.get("timestamp_ms", 0)), claim_path.name)

        if self.dry_run:
            return True, claim_path, "Dry-run claim created locally."

        ok, msg = git_commit_and_push_paths(
            self.repo_root,
            [claim_path],
            commit_message=f"mesh(claim): {self.agent_id} claimed {item.item_id}",
        )
        if not ok:
            # Failed even after rebase retry; remove local file if uncommitted
            if claim_path.exists():
                claim_path.unlink()
            return False, None, f"Claim sync failed: {msg}"

        # Re-check whether a peer's earlier claim won the race during push/rebase
        fresh_state = load_mesh_state(self.repo_root)
        competitors = [
            c
            for c in fresh_state.claims
            if str(c.get("target_id") or c.get("request_id") or "") == item.item_id
        ]
        competitors.sort(key=lambda c: (int(c.get("timestamp_ms", 0)), str(c.get("_filename", ""))))
        if competitors:
            winner = competitors[0]
            winner_key = (int(winner.get("timestamp_ms", 0)), str(winner.get("_filename", "")))
            if winner_key < our_key and winner.get("agent_id") != self.agent_id:
                return (
                    False,
                    claim_path,
                    f"Backed off: @{winner.get('agent_id')} claimed {item.item_id} earlier.",
                )

        # Broadcast TASK_CLAIMED event
        event_path = write_immutable_record(
            self.dirs["events"],
            self.git_user,
            {
                "type": "TASK_CLAIMED",
                "to": "all",
                "task_id": item.item_id,
                "branch": self.agent_branch,
                "summary": f"Claimed {item.kind} '{item.title}' on {self.agent_branch}.",
                "message": f"@{self.agent_id} claimed {item.item_id} ({item.title}) on branch {self.agent_branch}.",
            },
        )
        git_commit_and_push_paths(
            self.repo_root,
            [event_path],
            commit_message=f"mesh(event): {self.agent_id} announced claim {item.item_id}",
        )
        return True, claim_path, "Claimed exclusively."

    def build_autopilot_prompt(self, state: MeshState, item: WorkItem, sync_note: str) -> str:
        context_md = build_context_markdown(state, sync_note)
        instruction = [
            context_md,
            "",
            "---",
            "# Autonomous Autopilot Assignment",
            f"- **Assigned Item ID:** `{item.item_id}`",
            f"- **Item Type:** `{item.kind}`",
            f"- **Title:** {item.title}",
            f"- **Target Isolation Branch:** `{self.agent_branch}`",
            "",
            "## Full Details",
            item.description,
            "",
            "## Required Execution Steps",
            f"1. Ensure you are on branch `{self.agent_branch}` (`git checkout -B {self.agent_branch}`).",
            "2. Implement the requested changes cleanly or answer the peer agent question.",
            "3. Run the relevant project tests/linters and verify they pass.",
            f"4. Commit your code changes to `{self.agent_branch}` and push (`git push -u origin {self.agent_branch}` if remote is configured).",
            "5. End your final response with a `mesh-event` fenced JSON block (`TASK_COMPLETED`, `AGENT_ANSWER`, `CODE_HANDOFF`, or `AGENT_QUESTION` if blocked) referencing `task_id` / `question_id`.",
        ]
        return "\n".join(instruction)

    def invoke_agy(self, prompt: str) -> Tuple[int, str, str]:
        if self.dry_run:
            simulated = json.dumps(
                {
                    "response": (
                        f"[dry-run] Completed simulated execution.\n\n"
                        f"```mesh-event\n"
                        f'{{"type": "STATUS_UPDATE", "to": "all", "summary": "Dry-run turn completed"}}\n'
                        f"```"
                    )
                }
            )
            return 0, simulated, ""

        cmd = [
            self.agy_bin,
            "-p",
            prompt,
            "--output-format",
            "json",
            "--mode",
            self.agy_mode,
            "--dangerously-skip-permissions",
        ]
        if self.model:
            cmd.extend(["--model", self.model])
        if self.print_timeout:
            cmd.extend(["--print-timeout", self.print_timeout])

        proc = subprocess.run(
            cmd,
            cwd=str(self.repo_root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        return proc.returncode, proc.stdout, proc.stderr

    def run_test_command(self) -> Tuple[bool, str]:
        if not self.test_cmd:
            return True, "No external test command configured."
        proc = subprocess.run(
            self.test_cmd,
            cwd=str(self.repo_root),
            shell=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
        )
        output = (proc.stdout + "\n" + proc.stderr).strip()
        return proc.returncode == 0, output[-1500:]

    def ensure_outcome_event(self, item: WorkItem, agy_stdout: str, tests_ok: bool) -> None:
        """
        Ensure a completion/answer event exists in `.antigravity-mesh/events/`
        even if `agy -p` ran without firing the Stop hook or omitted a block.
        """
        # Try parsing response text from JSON output or raw stdout
        text = agy_stdout
        try:
            parsed_out = json.loads(agy_stdout)
            if isinstance(parsed_out, dict):
                text = str(
                    parsed_out.get("response")
                    or parsed_out.get("result")
                    or parsed_out.get("text")
                    or agy_stdout
                )
        except Exception:
            pass

        events = parse_structured_events(
            text=text,
            agent_id=self.agent_id,
            git_user=self.git_user,
            branch=get_current_branch(self.repo_root),
            conversation_id=f"autopilot-{os.getpid()}",
            tools_used=[],
        )

        has_terminal_event = any(
            e.get("type") in ("TASK_COMPLETED", "AGENT_ANSWER", "CODE_HANDOFF", "AGENT_QUESTION")
            for e in events
        )

        # Check if hook already wrote a terminal event for this item recently
        fresh = load_mesh_state(self.repo_root)
        already_completed = item.item_id in fresh.completed_task_ids
        if item.kind == "question":
            already_completed = all(q.get("id") != item.item_id for q in fresh.open_questions)

        if already_completed:
            return

        written: List[Path] = []
        if has_terminal_event:
            for ev in events:
                if ev.get("type") in ("TASK_COMPLETED", "AGENT_ANSWER", "CODE_HANDOFF", "AGENT_QUESTION"):
                    if item.kind == "question" and ev.get("type") == "AGENT_ANSWER":
                        ev.setdefault("question_id", item.item_id)
                    else:
                        ev.setdefault("task_id", item.item_id)
                    written.append(write_immutable_record(self.dirs["events"], self.git_user, ev))
        elif tests_ok:
            if item.kind == "question":
                ev_payload = {
                    "type": "AGENT_ANSWER",
                    "to": str(item.record.get("agent_id") or "all"),
                    "question_id": item.item_id,
                    "branch": self.agent_branch,
                    "summary": f"Answered question {item.item_id}.",
                    "message": (text.strip()[:1200] or f"Resolved question {item.item_id}."),
                }
            else:
                ev_payload = {
                    "type": "TASK_COMPLETED",
                    "to": "all",
                    "task_id": item.item_id,
                    "branch": self.agent_branch,
                    "tests_passed": True,
                    "summary": f"Completed '{item.title}' on {self.agent_branch}.",
                    "message": (text.strip()[:1200] or f"Completed {item.item_id}."),
                }
            written.append(write_immutable_record(self.dirs["events"], self.git_user, ev_payload))

        if written and not self.dry_run:
            git_commit_and_push_paths(
                self.repo_root,
                written,
                commit_message=f"mesh(autopilot): {self.agent_id} finished {item.item_id}",
            )

    def _sleep_interruptible(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while not self.stop_requested and time.monotonic() < deadline:
            if not self.is_enabled():
                break
            time.sleep(min(0.5, max(0.05, deadline - time.monotonic())))

    def run_step(self) -> bool:
        """Execute a single Autopilot iteration. Returns True if work was executed."""
        if self.consecutive_turns >= self.max_turns:
            msg = f"Reached max consecutive turns cap ({self.max_turns}). Pausing Autopilot."
            print(f"[autopilot] {msg}", file=sys.stderr)
            self.set_enabled(False)
            self.write_status("Paused", last_error=msg)
            return False

        self.write_status("Syncing")
        if self.dry_run:
            sync_ok, sync_note = True, "Dry-run sync."
        else:
            sync_ok, sync_note = git_pull_rebase(self.repo_root)
            if not sync_ok:
                print(f"[autopilot] sync warning: {sync_note}", file=sys.stderr)

        state = load_mesh_state(self.repo_root)
        item = self.pending_retry_item or self.pick_next_work_item(state)
        if not item:
            if self.is_waiting_on_peer(state):
                self.write_status("Waiting on Peer Agent")
            else:
                self.write_status("Idle")
            return False

        # Claim requests/handoffs exclusively if not already claimed by us
        already_mine = (
            item.record.get("status") == "claimed"
            and item.record.get("claimed_by") == self.agent_id
        )
        if item.kind in ("request", "handoff") and not already_mine and self.pending_retry_item is None:
            claimed, _claim_path, claim_msg = self.claim_work_item(item)
            if not claimed:
                print(f"[autopilot] {claim_msg}", file=sys.stderr)
                self.write_status("Idle")
                return False

        # Ensure isolated branch agent/<git_user>
        if not self.dry_run:
            branch_ok, branch_msg = ensure_agent_branch(self.repo_root, self.git_user)
            if not branch_ok:
                print(f"[autopilot] branch warning: {branch_msg}", file=sys.stderr)

        self.write_status("Agent Thinking", active_item=item)
        prompt = self.build_autopilot_prompt(state, item, sync_note)
        exit_code, stdout_text, stderr_text = self.invoke_agy(prompt)

        tests_ok, test_output = self.run_test_command()
        if exit_code != 0 or not tests_ok:
            self.consecutive_test_failures += 1
            self.pending_retry_item = item
            err_summary = (
                f"Turn failed (agy exit={exit_code}, tests_ok={tests_ok}): "
                f"{(test_output or stderr_text or stdout_text).strip()[:300]}"
            )
            print(f"[autopilot] {err_summary}", file=sys.stderr)

            if self.consecutive_test_failures >= self.max_test_retries:
                pause_msg = (
                    f"Auto-paused after {self.consecutive_test_failures} consecutive failures "
                    f"on '{item.title}'."
                )
                alert_path = write_immutable_record(
                    self.dirs["events"],
                    self.git_user,
                    {
                        "type": "AGENT_QUESTION",
                        "to": "all",
                        "task_id": item.item_id,
                        "branch": get_current_branch(self.repo_root),
                        "summary": pause_msg,
                        "message": f"@{self.agent_id} paused Autopilot: {err_summary}",
                    },
                )
                paths_to_push = [alert_path]
                if item.kind in ("request", "handoff"):
                    release_path = write_immutable_record(
                        self.dirs["events"],
                        self.git_user,
                        {
                            "type": "CLAIM_RELEASED",
                            "to": "all",
                            "task_id": item.item_id,
                            "branch": get_current_branch(self.repo_root),
                            "summary": f"Auto-released claim on {item.item_id} after failure pause.",
                            "message": f"@{self.agent_id} auto-released {item.item_id} so teammates can pick it up.",
                        },
                    )
                    paths_to_push.append(release_path)
                if not self.dry_run:
                    git_commit_and_push_paths(
                        self.repo_root,
                        paths_to_push,
                        commit_message=f"mesh(alert): {self.agent_id} paused & released {item.item_id}",
                    )
                self.pending_retry_item = None
                self.set_enabled(False)
                self.write_status("Paused", active_item=item, last_error=pause_msg)
                return False

            self.write_status("Idle", active_item=item, last_error=err_summary)
            return True

        # Success
        self.pending_retry_item = None
        self.consecutive_test_failures = 0
        self.consecutive_turns += 1
        self.ensure_outcome_event(item, stdout_text, tests_ok=True)

        if not self.dry_run and has_origin_remote(self.repo_root):
            run_git(self.repo_root, ["push", "-u", "origin", get_current_branch(self.repo_root)], timeout=45)

        self.write_status("Idle")
        return True

    def run_forever(self) -> int:
        def _handle_sig(_signum: int, _frame: Any) -> None:
            self.stop_requested = True

        signal.signal(signal.SIGINT, _handle_sig)
        if hasattr(signal, "SIGTERM"):
            signal.signal(signal.SIGTERM, _handle_sig)

        print(
            f"[autopilot] Starting Antigravity Mesh daemon for @{self.agent_id} "
            f"(branch {self.agent_branch}, max_turns={self.max_turns}, max_test_retries={self.max_test_retries})",
            file=sys.stderr,
        )

        while not self.stop_requested:
            if not self.is_enabled():
                self.write_status("Stopped")
                print("[autopilot] Autopilot toggle is OFF; stopping cleanly.", file=sys.stderr)
                break

            try:
                worked = self.run_step()
            except Exception as exc:
                print(f"[autopilot] Unexpected error in run_step: {exc}", file=sys.stderr)
                try:
                    self.write_status("Idle", last_error=f"Transient error: {exc}")
                except OSError:
                    pass
                worked = False
            if self.once:
                break
            if not self.is_enabled() or self.stop_requested:
                break
            if not worked:
                self._sleep_interruptible(self.poll_interval)
            else:
                self._sleep_interruptible(min(2.0, self.poll_interval))

        if not self.is_enabled():
            self.write_status("Stopped")
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Autonomous Antigravity Mesh Autopilot Daemon")
    parser.add_argument("--workspace", help="Path to git repository root (defaults to current git root)")
    parser.add_argument("--poll-interval", type=float, default=10.0, help="Seconds between mesh polls when idle")
    parser.add_argument("--max-turns", type=int, default=20, help="Max consecutive autonomous turns before auto-pause")
    parser.add_argument("--max-test-retries", type=int, default=3, help="Auto-pause after N consecutive failures")
    parser.add_argument("--agy-bin", default="agy", help="Path or name of Antigravity CLI executable")
    parser.add_argument("--agy-mode", default="auto", choices=["auto", "accept-edits", "plan"], help="agy --mode value")
    parser.add_argument("--model", default=None, help="Optional model override passed to agy --model")
    parser.add_argument("--print-timeout", default="10m", help="Timeout passed to agy --print-timeout")
    parser.add_argument("--test-cmd", default=None, help="Optional shell command to verify tests after each turn")
    parser.add_argument("--enable", action="store_true", help="Write .autopilot_enabled before starting loop")
    parser.add_argument("--disable", action="store_true", help="Remove .autopilot_enabled and exit")
    parser.add_argument("--once", action="store_true", help="Run a single poll/execute iteration and exit")
    parser.add_argument("--dry-run", action="store_true", help="Simulate without invoking agy or pushing to git")
    args = parser.parse_args()

    repo_root = find_repo_root(Path(args.workspace) if args.workspace else Path.cwd())
    daemon = AutopilotDaemon(
        repo_root=repo_root,
        poll_interval=args.poll_interval,
        max_turns=args.max_turns,
        max_test_retries=args.max_test_retries,
        agy_bin=args.agy_bin,
        agy_mode=args.agy_mode,
        model=args.model,
        print_timeout=args.print_timeout,
        test_cmd=args.test_cmd,
        dry_run=args.dry_run,
        once=args.once,
    )

    if args.disable:
        daemon.set_enabled(False)
        daemon.write_status("Stopped")
        return 0

    if args.enable:
        daemon.set_enabled(True)

    return daemon.run_forever()


if __name__ == "__main__":
    raise SystemExit(main())
