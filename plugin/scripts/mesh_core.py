#!/usr/bin/env python3
"""
Core zero-conflict storage, Git synchronization, and state aggregation engine
for Antigravity Mesh.

Every shared record is stored as an immutable, uniquely named JSON file:
    <timestamp_ms>-<git_user>-<short_uuid>.json
inside:
    .antigravity-mesh/events/
    .antigravity-mesh/requests/
    .antigravity-mesh/claims/

Because no two agents ever mutate the same file, `git pull --rebase` never
produces merge conflicts on mesh state.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple


MESH_DIR_NAME = ".antigravity-mesh"
EVENTS_SUBDIR = "events"
REQUESTS_SUBDIR = "requests"
CLAIMS_SUBDIR = "claims"

LOCAL_AUTOPILOT_ENABLED = ".autopilot_enabled"
LOCAL_AUTOPILOT_STATUS = ".autopilot_status.json"
LOCAL_EMIT_STATE = ".emit_state.json"

EVENT_TYPES = {
    "TASK_CLAIMED",
    "AGENT_QUESTION",
    "AGENT_ANSWER",
    "CODE_HANDOFF",
    "TASK_COMPLETED",
    "STATUS_UPDATE",
}

PRIORITY_ORDER = {
    "critical": 0,
    "high": 1,
    "normal": 2,
    "low": 3,
}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def now_ms() -> int:
    return int(time.time() * 1000)


def sanitize_slug(raw: str, fallback: str = "agent") -> str:
    cleaned = re.sub(r"[^a-z0-9_-]+", "-", raw.strip().lower()).strip("-_")
    return cleaned or fallback


def run_git(
    repo_root: Path,
    args: List[str],
    check: bool = False,
    timeout: int = 30,
    env_extra: Optional[Dict[str, str]] = None,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    if env_extra:
        env.update(env_extra)
    proc = subprocess.run(
        ["git", "-C", str(repo_root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env=env,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(
            f"git {' '.join(args)} failed (exit {proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}"
        )
    return proc


def find_repo_root(start_dir: Optional[Path] = None) -> Path:
    candidate = (start_dir or Path.cwd()).resolve()
    if candidate.is_file():
        candidate = candidate.parent
    proc = subprocess.run(
        ["git", "-C", str(candidate), "rev-parse", "--show-toplevel"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode == 0 and proc.stdout.strip():
        return Path(proc.stdout.strip()).resolve()
    return candidate


def get_git_user(repo_root: Path) -> str:
    override = os.environ.get("ANTIGRAVITY_MESH_USER", "").strip()
    if override:
        return sanitize_slug(override)
    proc = run_git(repo_root, ["config", "user.name"])
    if proc.returncode == 0 and proc.stdout.strip():
        return sanitize_slug(proc.stdout.strip())
    for env_key in ("GIT_AUTHOR_NAME", "USER", "USERNAME"):
        val = os.environ.get(env_key, "").strip()
        if val:
            return sanitize_slug(val)
    return "teammate"


def get_agent_id(git_user: str) -> str:
    return f"{git_user}-agent"


def get_agent_branch(git_user: str) -> str:
    return f"agent/{git_user}"


def get_current_branch(repo_root: Path) -> str:
    proc = run_git(repo_root, ["rev-parse", "--abbrev-ref", "HEAD"])
    if proc.returncode == 0 and proc.stdout.strip():
        branch = proc.stdout.strip()
        if branch != "HEAD":
            return branch
    # Fallback for unborn HEAD
    proc = run_git(repo_root, ["symbolic-ref", "--short", "HEAD"])
    if proc.returncode == 0 and proc.stdout.strip():
        return proc.stdout.strip()
    return "main"


def has_commits(repo_root: Path) -> bool:
    proc = run_git(repo_root, ["rev-parse", "--verify", "HEAD"])
    return proc.returncode == 0


def has_origin_remote(repo_root: Path) -> bool:
    proc = run_git(repo_root, ["remote", "get-url", "origin"])
    return proc.returncode == 0 and bool(proc.stdout.strip())


def remote_branch_exists(repo_root: Path, branch: str, remote: str = "origin") -> bool:
    if not has_origin_remote(repo_root):
        return False
    proc = run_git(repo_root, ["ls-remote", "--heads", remote, branch], timeout=20)
    return proc.returncode == 0 and bool(proc.stdout.strip())


def get_mesh_dirs(repo_root: Path) -> Dict[str, Path]:
    base = repo_root / MESH_DIR_NAME
    return {
        "base": base,
        "events": base / EVENTS_SUBDIR,
        "requests": base / REQUESTS_SUBDIR,
        "claims": base / CLAIMS_SUBDIR,
    }


def ensure_mesh_dirs(repo_root: Path) -> Dict[str, Path]:
    dirs = get_mesh_dirs(repo_root)
    for key in ("base", "events", "requests", "claims"):
        dirs[key].mkdir(parents=True, exist_ok=True)
    return dirs


def unique_filename(git_user: str, timestamp_ms: Optional[int] = None) -> str:
    ts = timestamp_ms if timestamp_ms is not None else now_ms()
    short_id = uuid.uuid4().hex[:8]
    return f"{ts}-{sanitize_slug(git_user)}-{short_id}.json"


def write_immutable_record(
    directory: Path,
    git_user: str,
    payload: Dict[str, Any],
    timestamp_ms: Optional[int] = None,
) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    ts = timestamp_ms if timestamp_ms is not None else now_ms()
    record = dict(payload)
    record.setdefault("timestamp_ms", ts)
    record.setdefault("created_at", utc_now_iso())
    record.setdefault("author", git_user)
    record.setdefault("agent_id", get_agent_id(git_user))
    filename = unique_filename(git_user, ts)
    target = directory / filename
    record.setdefault("id", target.stem)

    # Write atomically via temp file in same directory, never overwriting existing files
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-", suffix=".json", dir=str(directory))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(record, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    return target


def git_pull_rebase(repo_root: Path, branch: Optional[str] = None) -> Tuple[bool, str]:
    """Pull latest changes via `git pull --rebase --autostash` safely."""
    if not has_origin_remote(repo_root):
        return True, "No origin remote configured; using local mesh state."
    if not has_commits(repo_root):
        return True, "Repository has no commits yet; skipping pull."

    target_branch = branch or get_current_branch(repo_root)
    # Always fetch origin first so remote tracking refs and agent/* branches stay fresh
    fetch_proc = run_git(repo_root, ["fetch", "origin", "--prune"], timeout=30)
    if fetch_proc.returncode != 0:
        return False, f"git fetch failed: {fetch_proc.stderr.strip()}"

    if not remote_branch_exists(repo_root, target_branch):
        # Also pull mesh state from origin/main if we are on a brand-new branch not yet pushed
        if target_branch != "main" and remote_branch_exists(repo_root, "main"):
            mesh_checkout = run_git(
                repo_root, ["checkout", "origin/main", "--", MESH_DIR_NAME]
            )
            if mesh_checkout.returncode == 0:
                return True, f"Synced {MESH_DIR_NAME}/ from origin/main (branch {target_branch} not pushed yet)."
        return True, f"Remote branch origin/{target_branch} does not exist yet."

    pull_proc = run_git(
        repo_root,
        ["pull", "--rebase", "--autostash", "origin", target_branch],
        timeout=45,
    )
    if pull_proc.returncode != 0:
        # Abort failed rebase to keep working tree clean
        run_git(repo_root, ["rebase", "--abort"])
        return False, f"git pull --rebase failed: {pull_proc.stderr.strip() or pull_proc.stdout.strip()}"
    return True, pull_proc.stdout.strip() or f"Pulled origin/{target_branch} cleanly."


def _commit_isolated_paths(repo_root: Path, rel_paths: List[str], message: str) -> Tuple[bool, str]:
    """
    Commit ONLY the specified paths using an isolated temporary Git index so
    unrelated staged/unstaged developer edits in the working tree are untouched.
    """
    git_dir_proc = run_git(repo_root, ["rev-parse", "--git-dir"], check=True)
    git_dir = Path(git_dir_proc.stdout.strip())
    if not git_dir.is_absolute():
        git_dir = (repo_root / git_dir).resolve()

    tmp_index = git_dir / f"mesh-index-{uuid.uuid4().hex[:8]}"
    env_extra = {"GIT_INDEX_FILE": str(tmp_index)}
    try:
        if has_commits(repo_root):
            read_proc = run_git(repo_root, ["read-tree", "HEAD"], env_extra=env_extra)
            if read_proc.returncode != 0:
                return False, f"git read-tree failed: {read_proc.stderr.strip()}"
        else:
            # Empty index for unborn repo
            pass

        add_proc = run_git(repo_root, ["add", "--", *rel_paths], env_extra=env_extra)
        if add_proc.returncode != 0:
            return False, f"git add failed: {add_proc.stderr.strip()}"

        diff_proc = run_git(repo_root, ["diff", "--cached", "--quiet", "--", *rel_paths], env_extra=env_extra)
        if diff_proc.returncode == 0:
            return True, "Nothing new to commit."

        commit_proc = run_git(
            repo_root,
            ["commit", "-m", message, "--", *rel_paths],
            env_extra=env_extra,
        )
        if commit_proc.returncode != 0:
            return False, f"git commit failed: {commit_proc.stderr.strip() or commit_proc.stdout.strip()}"

        # Sync the main index entries for ONLY the newly committed paths so
        # `git pull --rebase --autostash` recognizes them as tracked in HEAD.
        run_git(repo_root, ["reset", "--mixed", "--quiet", "HEAD", "--", *rel_paths])
        return True, commit_proc.stdout.strip() or "Committed mesh record."
    finally:
        if tmp_index.exists():
            tmp_index.unlink()


def git_commit_and_push_paths(
    repo_root: Path,
    paths: Iterable[Path],
    commit_message: str,
    max_retries: int = 5,
) -> Tuple[bool, str]:
    """
    Commit specific immutable mesh files cleanly and push to origin, retrying
    with `git pull --rebase` if a peer agent pushed concurrently.
    """
    rel_paths: List[str] = []
    for p in paths:
        rp = Path(p).resolve().relative_to(repo_root.resolve())
        rel_paths.append(rp.as_posix())

    if not rel_paths:
        return True, "No mesh files to commit."

    ok, commit_msg = _commit_isolated_paths(repo_root, rel_paths, commit_message)
    if not ok:
        return False, commit_msg

    if not has_origin_remote(repo_root):
        return True, f"Committed locally ({commit_msg}); no origin remote configured."

    branch = get_current_branch(repo_root)
    last_err = ""
    for attempt in range(1, max_retries + 1):
        push_proc = run_git(repo_root, ["push", "-u", "origin", branch], timeout=45)
        if push_proc.returncode == 0:
            return True, f"Pushed {', '.join(rel_paths)} to origin/{branch}."

        last_err = push_proc.stderr.strip() or push_proc.stdout.strip()
        # Rebase onto updated remote and retry
        pull_ok, pull_msg = git_pull_rebase(repo_root, branch)
        if not pull_ok:
            return False, f"Push failed ({last_err}) and rebase failed ({pull_msg})."
        time.sleep(min(0.4 * attempt, 2.0))

    return False, f"Push failed after {max_retries} attempts: {last_err}"


def _read_json_records(directory: Path) -> List[Dict[str, Any]]:
    if not directory.exists():
        return []
    records: List[Dict[str, Any]] = []
    for entry in sorted(directory.iterdir()):
        if not entry.is_file() or entry.suffix.lower() != ".json":
            continue
        if entry.name.startswith("."):
            continue
        try:
            data = json.loads(entry.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            data.setdefault("id", entry.stem)
            data["_filename"] = entry.name
            data["_path"] = str(entry)
            if "timestamp_ms" not in data:
                # Try parsing prefix from filename `<timestamp_ms>-...`
                prefix = entry.stem.split("-", 1)[0]
                data["timestamp_ms"] = int(prefix) if prefix.isdigit() else 0
            records.append(data)
        except Exception as exc:
            print(f"[antigravity-mesh] warning: skipping {entry.name}: {exc}", file=sys.stderr)
    records.sort(key=lambda r: (int(r.get("timestamp_ms", 0)), str(r.get("_filename", ""))))
    return records


def list_agent_branches(repo_root: Path) -> List[Dict[str, Any]]:
    if not has_commits(repo_root):
        return []
    proc = run_git(
        repo_root,
        ["for-each-ref", "--format=%(refname:short)|%(objectname:short)|%(committerdate:iso8601)", "refs/heads/agent/", "refs/remotes/origin/agent/"],
    )
    if proc.returncode != 0:
        return []
    seen: Dict[str, Dict[str, Any]] = {}
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split("|", 2)
        ref = parts[0]
        sha = parts[1] if len(parts) > 1 else ""
        date = parts[2] if len(parts) > 2 else ""
        short_name = ref[len("origin/"):] if ref.startswith("origin/") else ref
        item = seen.setdefault(
            short_name,
            {"branch": short_name, "local": False, "remote": False, "sha": sha, "updated_at": date},
        )
        if ref.startswith("origin/"):
            item["remote"] = True
        else:
            item["local"] = True
            item["sha"] = sha
            item["updated_at"] = date
    return sorted(seen.values(), key=lambda x: x["branch"])


@dataclass
class MeshState:
    repo_root: Path
    git_user: str
    agent_id: str
    current_branch: str
    requests: List[Dict[str, Any]] = field(default_factory=list)
    claims: List[Dict[str, Any]] = field(default_factory=list)
    events: List[Dict[str, Any]] = field(default_factory=list)
    open_requests: List[Dict[str, Any]] = field(default_factory=list)
    active_claims: List[Dict[str, Any]] = field(default_factory=list)
    open_questions: List[Dict[str, Any]] = field(default_factory=list)
    pending_handoffs: List[Dict[str, Any]] = field(default_factory=list)
    completed_task_ids: set[str] = field(default_factory=set)
    agent_branches: List[Dict[str, Any]] = field(default_factory=list)


def load_mesh_state(repo_root: Path) -> MeshState:
    dirs = ensure_mesh_dirs(repo_root)
    git_user = get_git_user(repo_root)
    agent_id = get_agent_id(git_user)
    current_branch = get_current_branch(repo_root)

    requests = _read_json_records(dirs["requests"])
    claims = _read_json_records(dirs["claims"])
    events = _read_json_records(dirs["events"])

    # Determine winning claim per target_id (earliest timestamp_ms, then filename)
    claims_by_target: Dict[str, Dict[str, Any]] = {}
    for claim in claims:
        target_id = str(claim.get("target_id") or claim.get("request_id") or "").strip()
        if not target_id:
            continue
        if target_id not in claims_by_target:
            claims_by_target[target_id] = claim

    completed_ids: set[str] = set()
    answered_question_ids: set[str] = set()
    claimed_from_events: Dict[str, Dict[str, Any]] = {}

    for ev in events:
        ev_type = str(ev.get("type", "")).upper()
        task_id = str(ev.get("task_id") or ev.get("request_id") or "").strip()
        if ev_type == "TASK_COMPLETED" and task_id:
            completed_ids.add(task_id)
        elif ev_type == "TASK_CLAIMED" and task_id and task_id not in claimed_from_events:
            claimed_from_events[task_id] = ev
        elif ev_type == "AGENT_ANSWER":
            qid = str(ev.get("question_id") or ev.get("in_reply_to") or "").strip()
            if qid:
                answered_question_ids.add(qid)

    open_requests: List[Dict[str, Any]] = []
    active_claims: List[Dict[str, Any]] = []

    for req in requests:
        req_id = str(req.get("id", ""))
        winning_claim = claims_by_target.get(req_id) or claimed_from_events.get(req_id)
        if req_id in completed_ids:
            req["status"] = "completed"
        elif winning_claim:
            req["status"] = "claimed"
            req["claimed_by"] = winning_claim.get("agent_id") or winning_claim.get("author")
            req["claim_id"] = winning_claim.get("id")
            active_claims.append(winning_claim)
        else:
            req["status"] = "open"
            open_requests.append(req)

    # Also track standalone claims whose target wasn't in requests (e.g. sub-task claim)
    known_req_ids = {str(r.get("id", "")) for r in requests}
    for target_id, claim in claims_by_target.items():
        if target_id not in known_req_ids and target_id not in completed_ids:
            active_claims.append(claim)

    open_questions: List[Dict[str, Any]] = []
    pending_handoffs: List[Dict[str, Any]] = []
    for ev in events:
        ev_type = str(ev.get("type", "")).upper()
        ev_id = str(ev.get("id", ""))
        if ev_type == "AGENT_QUESTION" and ev_id not in answered_question_ids:
            open_questions.append(ev)
        elif ev_type == "CODE_HANDOFF":
            handoff_task = str(ev.get("task_id") or ev_id)
            if handoff_task not in completed_ids and handoff_task not in claims_by_target:
                pending_handoffs.append(ev)

    return MeshState(
        repo_root=repo_root,
        git_user=git_user,
        agent_id=agent_id,
        current_branch=current_branch,
        requests=requests,
        claims=claims,
        events=events,
        open_requests=open_requests,
        active_claims=active_claims,
        open_questions=open_questions,
        pending_handoffs=pending_handoffs,
        completed_task_ids=completed_ids,
        agent_branches=list_agent_branches(repo_root),
    )


def sort_requests_for_agent(requests: List[Dict[str, Any]], agent_id: str) -> List[Dict[str, Any]]:
    def sort_key(req: Dict[str, Any]) -> Tuple[int, int, int, str]:
        target = str(req.get("target_agent") or req.get("to") or "").strip().lstrip("@")
        targeted_to_me = 0 if target in (agent_id, "all", "") else 1
        direct_bonus = 0 if target == agent_id else 1
        prio = PRIORITY_ORDER.get(str(req.get("priority", "normal")).lower(), 2)
        ts = int(req.get("timestamp_ms", 0))
        return (targeted_to_me, prio, direct_bonus, str(ts).zfill(16))

    return sorted(requests, key=sort_key)


def ensure_agent_branch(repo_root: Path, git_user: str, base_branch: str = "main") -> Tuple[bool, str]:
    """Ensure the repo is checked out on `agent/<git_user>` without losing uncommitted edits."""
    target = get_agent_branch(git_user)
    current = get_current_branch(repo_root)
    if current == target:
        return True, f"Already on branch {target}."

    if not has_commits(repo_root):
        proc = run_git(repo_root, ["checkout", "-B", target])
        return proc.returncode == 0, proc.stdout.strip() or proc.stderr.strip()

    # Check if local branch exists
    exists = run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/heads/{target}"])
    if exists.returncode == 0:
        proc = run_git(repo_root, ["checkout", target])
        if proc.returncode == 0:
            return True, f"Switched to existing branch {target}."
        return False, proc.stderr.strip()

    # Check if remote branch exists
    if remote_branch_exists(repo_root, target):
        proc = run_git(repo_root, ["checkout", "-b", target, f"origin/{target}"])
        if proc.returncode == 0:
            return True, f"Checked out tracking branch {target} from origin/{target}."
        return False, proc.stderr.strip()

    # Create from base_branch if available, else current HEAD
    start_point = base_branch if run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/heads/{base_branch}"]).returncode == 0 else "HEAD"
    proc = run_git(repo_root, ["checkout", "-b", target, start_point])
    if proc.returncode == 0:
        return True, f"Created branch {target} from {start_point}."
    return False, proc.stderr.strip()
