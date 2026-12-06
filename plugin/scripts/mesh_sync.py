#!/usr/bin/env python3
"""
ColabWithGemini lifecycle hook & CLI synchronization bridge (`mesh_sync.py`).

Modes:
  --mode inject   SessionStart hook: pulls remote mesh state, aggregates
                  chronological events, open requests, lease-checked claims,
                  teammate personas, and peer questions, and outputs both
                  model context + a sleek `user_markdown` status banner.
  --mode emit     Stop hook: extracts the completed turn from Antigravity's
                  `transcript.jsonl`, parses structured MESH_EVENT blocks or
                  @agent directives, writes immutable event file(s) to
                  `.antigravity-mesh/events/`, commits, and pushes to GitHub.
  --mode request  Create a new change request in `.antigravity-mesh/requests/`
                  and push immediately.
  --mode status   Print a JSON mesh summary including roster and branch health.

Designed to fail open: hook modes (`inject`, `emit`) always exit 0 and emit
valid JSON even if Git or network operations encounter transient errors.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from mesh_core import (  # noqa: E402
    DEFAULT_CLAIM_TTL_SEC,
    EVENT_TYPES,
    LOCAL_EMIT_STATE,
    MESH_DIR_NAME,
    MeshState,
    ensure_mesh_dirs,
    find_repo_root,
    get_agent_branch,
    get_agent_id,
    get_agent_persona,
    get_current_branch,
    get_git_user,
    get_main_branch,
    git_commit_and_push_paths,
    git_pull_rebase,
    has_origin_remote,
    init_colab_mesh,
    is_git_repo,
    is_mesh_initialized,
    list_agent_branches,
    load_mesh_state,
    run_git,
    sort_requests_for_agent,
    utc_now_iso,
    write_immutable_record,
)


def _configure_utf8_stdio() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


MESH_EVENT_BLOCK_RE = re.compile(
    r"```(?:mesh-event|json)\s*\r?\n(\{.*?\})\s*\r?\n```",
    re.DOTALL | re.IGNORECASE,
)

AT_AGENT_DIRECTIVE_RE = re.compile(
    r"(?:^|\n)\s*(?:[-*]\s*)?(?:@[a-z0-9_-]+\s*->\s*)?@([a-z0-9_-]+-agent|all)\s*:\s*(.+)",
    re.IGNORECASE,
)


def read_stdin_payload() -> Dict[str, Any]:
    if sys.stdin is None or sys.stdin.isatty():
        return {}
    try:
        raw = sys.stdin.read().strip()
        if not raw:
            return {}
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        print(f"[colabwithgemini] warning: failed to parse stdin JSON: {exc}", file=sys.stderr)
        return {}


def resolve_repo_root(stdin_payload: Dict[str, Any], explicit_workspace: Optional[str]) -> Path:
    candidates: List[Path] = []
    if explicit_workspace:
        candidates.append(Path(explicit_workspace))
    cwd = stdin_payload.get("cwd")
    if isinstance(cwd, str) and cwd.strip():
        candidates.append(Path(cwd.strip()))
    ws_paths = stdin_payload.get("workspacePaths")
    if isinstance(ws_paths, list):
        for p in ws_paths:
            if isinstance(p, str) and p.strip():
                candidates.append(Path(p.strip()))
    candidates.append(Path.cwd())

    for cand in candidates:
        if cand.exists():
            root = find_repo_root(cand)
            if (root / ".git").exists() or (root / ".antigravity-mesh").exists():
                return root
    return find_repo_root(candidates[0] if candidates else Path.cwd())


def build_user_banner_markdown(state: MeshState) -> str:
    """Compact Gemini-styled banner rendered inline for the user on SessionStart."""
    persona = state.persona or get_agent_persona(state.git_user)
    glyph = persona.get("glyph", "✦")
    title = persona.get("title", "Sapphire Spark")
    online_peers = [m for m in state.roster if not m.get("is_self") and m.get("presence") in ("online", "recent")]
    peer_str = (
        ", ".join(f"`@{m['agent_id']}`" for m in online_peers[:4])
        if online_peers
        else "solo constellation"
    )
    parts = [
        f"{glyph} **ColabWithGemini** · `{state.agent_id}` (*{title}*) on `{state.current_branch}`",
        f"**{len(state.open_requests)}** open requests · **{len(state.open_questions)}** peer Qs · **{len(state.active_claims)}** active claims · Peers: {peer_str}",
    ]
    return " — ".join(parts)


def build_context_markdown(state: MeshState, sync_note: str, max_events: int = 25) -> str:
    persona = state.persona or get_agent_persona(state.git_user)
    branches_str = (
        ", ".join(
            f"`{b['branch']}` (+{b.get('ahead', 0)}{', conflict' if not b.get('clean_merge', True) else ''})"
            for b in state.agent_branches
        )
        or "none"
    )
    roster_str = (
        ", ".join(
            f"`@{m['agent_id']}` ({m['persona']['title']}, {m['presence']})"
            for m in state.roster[:8]
        )
        or f"`@{state.agent_id}`"
    )

    lines: List[str] = [
        "# ColabWithGemini — Multi-Agent Session Context",
        "",
        f"- **Local Identity:** `@{state.agent_id}` (git user: `{state.git_user}`, persona: *{persona.get('title')} — {persona.get('role')}*)",
        f"- **Recommended Isolation Branch:** `{get_agent_branch(state.git_user)}` (current: `{state.current_branch}`)",
        f"- **Sync Status:** {sync_note}",
        f"- **Teammate Constellation:** {roster_str}",
        f"- **Active `agent/*` Branches:** {branches_str}",
        "",
    ]

    ordered_open = sort_requests_for_agent(state.open_requests, state.agent_id)
    lines.append(f"## Open Change Requests ({len(ordered_open)})")
    if ordered_open:
        for req in ordered_open[:15]:
            prio = str(req.get("priority", "normal")).upper()
            target = req.get("target_agent") or req.get("to") or "all"
            author = req.get("author", "unknown")
            title = req.get("title") or req.get("summary") or req.get("description") or "(no description)"
            title_short = str(title).strip().replace("\n", " ")[:180]
            lines.append(
                f"- `[{prio}]` `{req['id']}` (from `{author}` -> `@{target}`): {title_short}"
            )
    else:
        lines.append("- No unclaimed open requests.")
    lines.append("")

    lines.append(f"## Unanswered Peer Agent Questions ({len(state.open_questions)})")
    if state.open_questions:
        for q in state.open_questions[:15]:
            sender = q.get("agent_id") or q.get("author", "unknown")
            recipient = q.get("to") or "all"
            msg = str(q.get("message") or q.get("summary") or "").strip().replace("\n", " ")[:200]
            lines.append(f"- `{q['id']}` (`@{sender}` -> `@{recipient}`): {msg}")
    else:
        lines.append("- No unanswered questions.")
    lines.append("")

    if state.active_claims:
        lines.append(f"## Active Lease-Protected Claims ({len(state.active_claims)})")
        for c in state.active_claims[:15]:
            holder = c.get("agent_id") or c.get("author", "unknown")
            target_id = c.get("target_id") or c.get("request_id") or "unknown"
            branch = c.get("branch", "")
            branch_note = f" on `{branch}`" if branch else ""
            lines.append(f"- `{target_id}` claimed by `@{holder}`{branch_note}")
        lines.append("")

    if state.expired_claims:
        lines.append(f"## Expired Stale Claims Reopened ({len(state.expired_claims)})")
        for ec in state.expired_claims[-5:]:
            lines.append(
                f"- `{ec.get('target_id')}` (stale lease from `@{ec.get('agent_id')}` expired; task is open again)"
            )
        lines.append("")

    if state.pending_handoffs:
        lines.append(f"## Pending Code Handoffs ({len(state.pending_handoffs)})")
        for h in state.pending_handoffs[:10]:
            sender = h.get("agent_id") or h.get("author", "unknown")
            recipient = h.get("to") or "all"
            branch = h.get("branch", "")
            summary = str(h.get("summary") or h.get("message") or "").strip().replace("\n", " ")[:180]
            lines.append(f"- `{h['id']}` (`@{sender}` -> `@{recipient}`, branch `{branch}`): {summary}")
        lines.append("")

    recent = state.events[-max_events:]
    lines.append(f"## Recent Multi-Agent Feed (last {len(recent)} of {len(state.events)})")
    if recent:
        for ev in recent:
            ev_type = str(ev.get("type", "STATUS_UPDATE")).upper()
            sender = ev.get("agent_id") or ev.get("author", "unknown")
            recipient = ev.get("to") or "all"
            ts = ev.get("created_at", "")
            branch = ev.get("branch", "")
            summary = str(ev.get("summary") or ev.get("message") or "").strip().replace("\n", " ")[:180]
            branch_tag = f" [{branch}]" if branch else ""
            lines.append(f"- `{ts}` **[{ev_type}]** `@{sender}` -> `@{recipient}`{branch_tag}: {summary}")
    else:
        lines.append("- No events recorded yet.")

    lines.extend([
        "",
        "## Protocol & Custom UI Tools",
        "- Call `open_colab_studio` (MCP tool) whenever the user wants the interactive visual Colab Studio board in their Side Pane or Chat!",
        "- Activate skill `mesh-coordinator` before claiming work or handing off tasks.",
        "- Never modify existing files in `.antigravity-mesh/` — always create new immutable JSON files or emit `mesh-event` blocks.",
    ])
    return "\n".join(lines)


def _load_emit_state(repo_root: Path) -> Dict[str, Any]:
    path = repo_root / ".antigravity-mesh" / LOCAL_EMIT_STATE
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_emit_state(repo_root: Path, state: Dict[str, Any]) -> None:
    path = repo_root / ".antigravity-mesh" / LOCAL_EMIT_STATE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")


def extract_turn_from_transcript(
    transcript_path: Path,
    min_step_index: int = -1,
) -> Tuple[int, str, str, List[str]]:
    if not transcript_path.exists():
        return -1, "", "", []

    entries: List[Dict[str, Any]] = []
    with transcript_path.open("r", encoding="utf-8", errors="replace") as handle:
        for raw_line in handle:
            line = raw_line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if isinstance(obj, dict):
                    entries.append(obj)
            except json.JSONDecodeError:
                continue

    if not entries:
        return -1, "", "", []

    last_user_idx = -1
    for i, entry in enumerate(entries):
        if entry.get("type") == "USER_INPUT" or entry.get("source") == "USER_EXPLICIT":
            last_user_idx = i

    turn_entries = entries[last_user_idx:] if last_user_idx >= 0 else entries
    max_step = max((int(e.get("step_index", -1)) for e in turn_entries), default=-1)
    if max_step <= min_step_index:
        return max_step, "", "", []

    user_prompt = ""
    assistant_chunks: List[str] = []
    tools_used: List[str] = []

    for entry in turn_entries:
        etype = entry.get("type", "")
        source = entry.get("source", "")
        content = entry.get("content")
        if etype == "USER_INPUT" and isinstance(content, str):
            user_prompt = content.strip()
            continue

        if source == "MODEL" and etype == "PLANNER_RESPONSE":
            if isinstance(content, str) and content.strip():
                assistant_chunks.append(content.strip())
            tool_calls = entry.get("tool_calls")
            if isinstance(tool_calls, list):
                for tc in tool_calls:
                    if isinstance(tc, dict) and tc.get("name"):
                        tools_used.append(str(tc["name"]))
        elif source == "MODEL" and etype in ("ASSISTANT_MESSAGE", "FINAL_RESPONSE", "RESPONSE"):
            if isinstance(content, str) and content.strip():
                assistant_chunks.append(content.strip())

    unique_tools = list(dict.fromkeys(tools_used))
    combined_text = "\n\n".join(assistant_chunks).strip()
    return max_step, user_prompt, combined_text, unique_tools


def parse_structured_events(
    text: str,
    agent_id: str,
    git_user: str,
    branch: str,
    conversation_id: str,
    tools_used: List[str],
) -> List[Dict[str, Any]]:
    parsed: List[Dict[str, Any]] = []

    for match in MESH_EVENT_BLOCK_RE.finditer(text):
        raw_json = match.group(1).strip()
        try:
            obj = json.loads(raw_json)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue
        ev_type = str(obj.get("type", "")).upper().strip()
        if ev_type not in EVENT_TYPES:
            continue
        event: Dict[str, Any] = {
            "type": ev_type,
            "author": git_user,
            "agent_id": agent_id,
            "to": str(obj.get("to") or "all").lstrip("@"),
            "branch": str(obj.get("branch") or branch),
            "conversation_id": conversation_id,
            "summary": str(obj.get("summary") or obj.get("message") or "").strip(),
            "message": str(obj.get("message") or obj.get("summary") or "").strip(),
        }
        for optional_key in (
            "task_id",
            "request_id",
            "question_id",
            "in_reply_to",
            "files_changed",
            "tests_passed",
            "lease_ttl_sec",
            "subtasks",
            "metadata",
        ):
            if optional_key in obj and obj[optional_key] is not None:
                event[optional_key] = obj[optional_key]
        parsed.append(event)

    if parsed:
        return parsed

    mentions: List[Tuple[str, str]] = []
    for m in AT_AGENT_DIRECTIVE_RE.finditer(text):
        recipient = m.group(1).strip().lstrip("@")
        body = m.group(2).strip()
        if recipient != agent_id and body:
            mentions.append((recipient, body))

    if mentions:
        for recipient, body in mentions:
            is_question = "?" in body
            parsed.append(
                {
                    "type": "AGENT_QUESTION" if is_question else "STATUS_UPDATE",
                    "author": git_user,
                    "agent_id": agent_id,
                    "to": recipient,
                    "branch": branch,
                    "conversation_id": conversation_id,
                    "summary": body[:240],
                    "message": body,
                    "tools_used": tools_used,
                }
            )
        return parsed

    return parsed


def _record_active_workspace(repo_root: Path) -> None:
    """Persist the most recently active Antigravity workspace for the Global MCP Studio."""
    prefs_path = Path.home() / ".antigravity-mesh-studio.json"
    try:
        data: Dict[str, Any] = {}
        if prefs_path.exists():
            loaded = json.loads(prefs_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        resolved = str(repo_root.resolve())
        recent = [str(p) for p in data.get("recent_workspaces", []) if isinstance(p, str) and p != resolved]
        recent.insert(0, resolved)
        data["last_workspace"] = resolved
        data["recent_workspaces"] = recent[:8]
        data["updated_at"] = utc_now_iso()
        prefs_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    except Exception:
        pass


def mode_inject(stdin_payload: Dict[str, Any], workspace: Optional[str], dry_run: bool) -> int:
    repo_root = resolve_repo_root(stdin_payload, workspace)
    if not is_mesh_initialized(repo_root):
        sys.stdout.write(json.dumps({"injectSteps": []}) + "\n")
        sys.stdout.flush()
        return 0
    ensure_mesh_dirs(repo_root)
    if not dry_run:
        _record_active_workspace(repo_root)

    if dry_run:
        sync_note = "Dry-run mode (skipped git pull --rebase)."
    else:
        ok, sync_note = git_pull_rebase(repo_root)
        if not ok:
            print(f"[colabwithgemini] warning: {sync_note}", file=sys.stderr)

    state = load_mesh_state(repo_root)
    context_md = build_context_markdown(state, sync_note)
    banner_md = build_user_banner_markdown(state)

    output = {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": context_md,
                    "metadata": {
                        "user_markdown": banner_md,
                    },
                }
            }
        ]
    }
    sys.stdout.write(json.dumps(output, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


def mode_emit(stdin_payload: Dict[str, Any], workspace: Optional[str], dry_run: bool) -> int:
    repo_root = resolve_repo_root(stdin_payload, workspace)
    if not is_mesh_initialized(repo_root):
        sys.stdout.write(json.dumps({"decision": "allow"}) + "\n")
        sys.stdout.flush()
        return 0
    dirs = ensure_mesh_dirs(repo_root)
    if not dry_run:
        _record_active_workspace(repo_root)

    conversation_id = str(stdin_payload.get("conversationId") or "cli-session")
    transcript_raw = stdin_payload.get("transcriptPath")
    transcript_path = Path(transcript_raw) if isinstance(transcript_raw, str) and transcript_raw else None

    git_user = get_git_user(repo_root)
    agent_id = get_agent_id(git_user)
    state_before = load_mesh_state(repo_root)
    branch = state_before.current_branch

    emit_state = _load_emit_state(repo_root)
    conv_state = emit_state.get(conversation_id, {})
    last_step = int(conv_state.get("last_step_index", -1)) if isinstance(conv_state, dict) else -1
    last_hash = str(conv_state.get("last_hash", "")) if isinstance(conv_state, dict) else ""

    events_to_write: List[Dict[str, Any]] = []
    max_step = last_step
    turn_hash = ""

    if transcript_path and transcript_path.exists():
        max_step, _prompt, text, tools_used = extract_turn_from_transcript(
            transcript_path, min_step_index=last_step
        )
        if text or tools_used:
            turn_hash = hashlib.sha256(f"{max_step}:{text}:{','.join(tools_used)}".encode("utf-8")).hexdigest()
            if turn_hash != last_hash:
                events_to_write = parse_structured_events(
                    text=text,
                    agent_id=agent_id,
                    git_user=git_user,
                    branch=branch,
                    conversation_id=conversation_id,
                    tools_used=tools_used,
                )
    elif stdin_payload.get("lastAssistantMessage"):
        text = str(stdin_payload["lastAssistantMessage"]).strip()
        turn_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if text and turn_hash != last_hash:
            events_to_write = parse_structured_events(
                text=text,
                agent_id=agent_id,
                git_user=git_user,
                branch=branch,
                conversation_id=conversation_id,
                tools_used=[],
            )

    written_paths: List[Path] = []
    if events_to_write:
        for ev in events_to_write:
            path = write_immutable_record(dirs["events"], git_user, ev)
            written_paths.append(path)

        emit_state[conversation_id] = {
            "last_step_index": max_step,
            "last_hash": turn_hash,
            "updated_at": utc_now_iso(),
        }
        _save_emit_state(repo_root, emit_state)

        if not dry_run:
            summary_label = events_to_write[0].get("type", "EVENT")
            ok, msg = git_commit_and_push_paths(
                repo_root,
                written_paths,
                commit_message=f"mesh({summary_label.lower()}): {agent_id} emitted {len(written_paths)} event(s)",
            )
            if not ok:
                print(f"[colabwithgemini] emit push warning: {msg}", file=sys.stderr)

    sys.stdout.write(json.dumps({"decision": "allow"}) + "\n")
    sys.stdout.flush()
    return 0


def mode_request(
    workspace: Optional[str],
    title: str,
    description: str,
    target_agent: str,
    priority: str,
    dry_run: bool,
) -> int:
    repo_root = find_repo_root(Path(workspace) if workspace else Path.cwd())
    dirs = ensure_mesh_dirs(repo_root)
    git_user = get_git_user(repo_root)

    payload = {
        "type": "CHANGE_REQUEST",
        "title": title.strip() or description.strip()[:80],
        "description": description.strip() or title.strip(),
        "target_agent": target_agent.strip().lstrip("@") or "all",
        "priority": priority.lower(),
        "author": git_user,
        "lease_ttl_sec": DEFAULT_CLAIM_TTL_SEC,
    }
    req_path = write_immutable_record(dirs["requests"], git_user, payload)
    pushed_msg = "Dry-run (not committed)."
    if not dry_run:
        ok, pushed_msg = git_commit_and_push_paths(
            repo_root,
            [req_path],
            commit_message=f"mesh(request): {payload['title'][:60]}",
        )
        if not ok:
            print(f"[colabwithgemini] request push warning: {pushed_msg}", file=sys.stderr)

    sys.stdout.write(
        json.dumps(
            {
                "ok": True,
                "request_file": str(req_path),
                "sync": pushed_msg,
            },
            indent=2,
        )
        + "\n"
    )
    return 0


def mode_status(workspace: Optional[str]) -> int:
    repo_root = find_repo_root(Path(workspace) if workspace else Path.cwd())
    state = load_mesh_state(repo_root)
    summary = {
        "repo_root": str(state.repo_root),
        "git_user": state.git_user,
        "agent_id": state.agent_id,
        "persona": state.persona,
        "current_branch": state.current_branch,
        "main_branch": state.main_branch,
        "open_requests": len(state.open_requests),
        "active_claims": len(state.active_claims),
        "expired_claims": len(state.expired_claims),
        "open_questions": len(state.open_questions),
        "pending_handoffs": len(state.pending_handoffs),
        "total_events": len(state.events),
        "roster": state.roster,
        "agent_branches": state.agent_branches,
    }
    sys.stdout.write(json.dumps(summary, indent=2) + "\n")
    return 0


def mode_doctor(workspace: Optional[str]) -> int:
    """Run non-destructive health diagnostics on the workspace for daily team readiness."""
    repo_root = find_repo_root(Path(workspace) if workspace else Path.cwd())
    git_ok = is_git_repo(repo_root)
    git_user_proc = run_git(repo_root, ["config", "user.name"]) if git_ok else None
    git_user_set = bool(git_user_proc and git_user_proc.returncode == 0 and git_user_proc.stdout.strip())
    git_user = get_git_user(repo_root)
    origin_ok = git_ok and has_origin_remote(repo_root)
    mesh_ok = is_mesh_initialized(repo_root)
    gitignore_ok = (repo_root / MESH_DIR_NAME / ".gitignore").is_file()
    current_branch = get_current_branch(repo_root) if git_ok else ""
    main_branch = get_main_branch(repo_root) if git_ok else "main"
    on_agent_branch = bool(current_branch and current_branch != main_branch and current_branch.startswith("agent/"))
    agy_ok = bool(shutil.which("agy"))
    branches = list_agent_branches(repo_root) if git_ok else []
    conflicted = [b["branch"] for b in branches if not b.get("clean_merge", True)]

    checks = [
        {"name": "is_git_repo", "ok": git_ok, "detail": str(repo_root)},
        {"name": "git_user_configured", "ok": git_user_set, "detail": git_user},
        {"name": "has_origin", "ok": origin_ok, "detail": "origin remote configured" if origin_ok else "no origin remote"},
        {"name": "mesh_initialized", "ok": mesh_ok, "detail": ".antigravity-mesh/ present" if mesh_ok else "not initialized"},
        {"name": "mesh_gitignore", "ok": gitignore_ok, "detail": ".antigravity-mesh/.gitignore present" if gitignore_ok else "missing"},
        {"name": "on_agent_branch", "ok": on_agent_branch, "detail": current_branch or "n/a"},
        {"name": "agy_cli_available", "ok": agy_ok, "detail": shutil.which("agy") or "agy not on PATH"},
        {"name": "clean_branches", "ok": len(conflicted) == 0, "detail": "all clean" if not conflicted else f"conflicts: {', '.join(conflicted)}"},
    ]
    recommendations: List[str] = []
    if not git_ok:
        recommendations.append("Run `git init -b main` to initialize a Git repository.")
    if git_ok and not git_user_set:
        recommendations.append("Set `git config user.name \"<your-handle>\"` so your `@<user>-agent` identity is unique.")
    if git_ok and not mesh_ok:
        recommendations.append("Click `Enable Colab` in Colab Studio or run `python3 mesh_sync.py --mode init`.")
    if git_ok and mesh_ok and not gitignore_ok:
        recommendations.append("Run `python3 mesh_sync.py --mode init` to create `.antigravity-mesh/.gitignore`.")
    if git_ok and not on_agent_branch:
        recommendations.append(f"Switch to isolated branch `agent/{git_user}` (`git checkout -B agent/{git_user}`).")
    if conflicted:
        recommendations.append(f"Resolve merge conflicts on branch(es): {', '.join(conflicted)}.")

    healthy = git_ok and git_user_set and mesh_ok and gitignore_ok and len(conflicted) == 0
    payload = {
        "healthy": healthy,
        "workspace": str(repo_root),
        "checks": checks,
        "recommendations": recommendations,
    }
    sys.stdout.write(json.dumps(payload, indent=2) + "\n")
    return 0


def main() -> int:
    _configure_utf8_stdio()
    parser = argparse.ArgumentParser(description="ColabWithGemini synchronization CLI & hook handler")
    parser.add_argument(
        "--mode",
        required=True,
        choices=["inject", "emit", "request", "status", "init", "doctor"],
        help="Execution mode",
    )
    parser.add_argument("--workspace", help="Override workspace / git repository root path")
    parser.add_argument("--dry-run", action="store_true", help="Skip remote git pull/push")
    parser.add_argument("--title", default="", help="Request title (for --mode request)")
    parser.add_argument("--description", default="", help="Request description (for --mode request)")
    parser.add_argument("--target", default="all", help="Target agent ID or 'all' (for --mode request)")
    parser.add_argument(
        "--priority",
        default="normal",
        choices=["critical", "high", "normal", "low"],
        help="Request priority (for --mode request)",
    )
    args = parser.parse_args()

    try:
        if args.mode == "inject":
            return mode_inject(read_stdin_payload(), args.workspace, args.dry_run)
        if args.mode == "emit":
            return mode_emit(read_stdin_payload(), args.workspace, args.dry_run)
        if args.mode == "request":
            if not (args.title or args.description):
                print("Error: --title or --description is required for --mode request", file=sys.stderr)
                return 2
            return mode_request(
                args.workspace,
                args.title,
                args.description,
                args.target,
                args.priority,
                args.dry_run,
            )
        if args.mode == "status":
            return mode_status(args.workspace)
        if args.mode == "init":
            repo_root = find_repo_root(Path(args.workspace) if args.workspace else Path.cwd())
            ok, msg = init_colab_mesh(repo_root)
            sys.stdout.write(json.dumps({"ok": ok, "workspace": str(repo_root), "message": msg}, indent=2) + "\n")
            return 0 if ok else 1
        if args.mode == "doctor":
            return mode_doctor(args.workspace)
        return 1
    except Exception as exc:
        print(f"[colabwithgemini] fail-open error in mode={args.mode}: {exc}", file=sys.stderr)
        if args.mode == "inject":
            sys.stdout.write(json.dumps({"injectSteps": []}) + "\n")
            return 0
        if args.mode == "emit":
            sys.stdout.write(json.dumps({"decision": "allow"}) + "\n")
            return 0
        if args.mode == "doctor":
            return mode_doctor(args.workspace)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
