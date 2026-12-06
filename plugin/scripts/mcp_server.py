#!/usr/bin/env python3
"""
ColabWithGemini MCP Server & MCP App Backend (`mcp_server.py`).

Pure-Python (zero external pip dependencies) Model Context Protocol stdio server
that powers the interactive **ColabWithGemini Studio** Custom UI inside Google
Antigravity:
  - Global Left Sidebar App ("ColabWithGemini")
  - Auxiliary Side Pane Tab ("Colab Studio")
  - Inline Conversation Cards (`colab_board_card`)

Implements SEP-1865 (`ui://colabwithgemini/studio.html` with MIME
`text/html;profile=mcp-app`) and exposes live zero-conflict `.antigravity-mesh/`
operations to both the agent and the interactive UI.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from mesh_core import (  # noqa: E402
    DEFAULT_CLAIM_TTL_SEC,
    EVENT_TYPES,
    LOCAL_AUTOPILOT_ENABLED,
    LOCAL_AUTOPILOT_STATUS,
    build_invite_prompt,
    ensure_mesh_dirs,
    find_repo_root,
    get_agent_id,
    get_agent_persona,
    get_git_user,
    get_origin_url,
    git_commit_and_push_paths,
    git_pull_rebase,
    load_mesh_state,
    merge_agent_branch_into_main,
    utc_now_iso,
    write_immutable_record,
)

APP_URI = "ui://colabwithgemini/studio.html"
HTML_PATH = PLUGIN_ROOT / "assets" / "colab_app.html"


def _configure_stdio() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


class ColabStudioServer:
    def __init__(self, data_dir: Optional[Path] = None) -> None:
        self.data_dir = data_dir
        if self.data_dir:
            self.data_dir.mkdir(parents=True, exist_ok=True)
        self.last_workspace: Optional[Path] = None

    def _state_file(self) -> Path:
        if self.data_dir:
            return self.data_dir / "studio_prefs.json"
        return Path.home() / ".antigravity-mesh-studio.json"

    def _global_prefs_file(self) -> Path:
        return Path.home() / ".antigravity-mesh-studio.json"

    def _read_prefs(self) -> Dict[str, Any]:
        for path in (self._global_prefs_file(), self._state_file()):
            if path.exists():
                try:
                    loaded = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        return loaded
                except Exception:
                    pass
        return {}

    def resolve_workspace(self, requested: Optional[str] = None) -> Path:
        candidates: List[Path] = []
        if requested and requested.strip():
            candidates.append(Path(requested.strip()))
        for env_key in ("COLAB_WORKSPACE", "ANTIGRAVITY_WORKSPACE", "WORKSPACE_FOLDER"):
            val = os.environ.get(env_key, "").strip()
            if val:
                candidates.append(Path(val))
        if self.last_workspace:
            candidates.append(self.last_workspace)

        prefs = self._read_prefs()
        if isinstance(prefs.get("last_workspace"), str) and prefs["last_workspace"].strip():
            candidates.append(Path(prefs["last_workspace"].strip()))

        candidates.append(Path.cwd())
        if PLUGIN_ROOT.parent.name == "plugins" and PLUGIN_ROOT.parent.parent.name in (".agents", ".agent"):
            candidates.append(PLUGIN_ROOT.parent.parent.parent)
        if (PLUGIN_ROOT.parent / ".antigravity-mesh").exists():
            candidates.append(PLUGIN_ROOT.parent)

        for cand in candidates:
            if cand.exists():
                root = find_repo_root(cand)
                if (root / ".antigravity-mesh").exists() or (root / ".git").exists():
                    self._remember_workspace(root)
                    return root

        fallback = find_repo_root(Path.cwd())
        self._remember_workspace(fallback)
        return fallback

    def _remember_workspace(self, root: Path) -> None:
        self.last_workspace = root
        resolved = str(root.resolve())
        for path in {self._global_prefs_file(), self._state_file()}:
            try:
                data: Dict[str, Any] = {}
                if path.exists():
                    loaded = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        data = loaded
                recent = [str(p) for p in data.get("recent_workspaces", []) if isinstance(p, str) and p != resolved]
                recent.insert(0, resolved)
                data["last_workspace"] = resolved
                data["recent_workspaces"] = recent[:8]
                data["updated_at"] = utc_now_iso()
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            except Exception:
                pass

    def _read_autopilot_status(self, repo_root: Path, agent_id: str, current_branch: str) -> Dict[str, Any]:
        mesh_base = repo_root / ".antigravity-mesh"
        enabled_path = mesh_base / LOCAL_AUTOPILOT_ENABLED
        status_path = mesh_base / LOCAL_AUTOPILOT_STATUS
        enabled = enabled_path.exists()
        if enabled:
            raw_flag = enabled_path.read_text(encoding="utf-8", errors="replace").strip().lower()
            if raw_flag in ("0", "false", "off", "no", "disabled"):
                enabled = False

        default_status: Dict[str, Any] = {
            "enabled": enabled,
            "state": "Idle" if enabled else "Stopped",
            "agent_id": agent_id,
            "branch": current_branch,
            "consecutive_turns": 0,
            "max_turns": 20,
            "consecutive_test_failures": 0,
            "max_test_retries": 3,
            "active_item_title": None,
            "last_error": None,
            "updated_at": utc_now_iso(),
        }
        if not status_path.exists():
            return default_status
        try:
            parsed = json.loads(status_path.read_text(encoding="utf-8"))
            if not isinstance(parsed, dict):
                return default_status
            raw_state = str(parsed.get("state") or default_status["state"])
            effective_state = (
                ("Idle" if raw_state == "Stopped" else raw_state)
                if enabled
                else ("Paused" if raw_state == "Paused" else "Stopped")
            )
            return {
                "enabled": enabled,
                "state": effective_state,
                "pid": parsed.get("pid"),
                "agent_id": parsed.get("agent_id") or agent_id,
                "branch": parsed.get("branch") or current_branch,
                "consecutive_turns": int(parsed.get("consecutive_turns") or 0),
                "max_turns": int(parsed.get("max_turns") or 20),
                "consecutive_test_failures": int(parsed.get("consecutive_test_failures") or 0),
                "max_test_retries": int(parsed.get("max_test_retries") or 3),
                "active_item_title": parsed.get("active_item_title"),
                "last_error": parsed.get("last_error"),
                "updated_at": parsed.get("updated_at") or utc_now_iso(),
            }
        except Exception:
            return default_status

    def build_snapshot(
        self,
        repo_root: Path,
        active_tab: str = "feed",
        inline_mode: bool = False,
        toast: Optional[str] = None,
    ) -> Dict[str, Any]:
        state = load_mesh_state(repo_root)
        autopilot = self._read_autopilot_status(repo_root, state.agent_id, state.current_branch)

        answered_ids = {
            str(e.get("question_id") or e.get("in_reply_to") or "")
            for e in state.events
            if str(e.get("type", "")).upper() == "AGENT_ANSWER"
        }

        feed: List[Dict[str, Any]] = []
        for req in state.requests[-80:]:
            feed.append(
                {
                    "id": req["id"],
                    "kind": "request",
                    "type": "CHANGE_REQUEST",
                    "author": req.get("author", "teammate"),
                    "agent_id": req.get("agent_id", f"{req.get('author', 'teammate')}-agent"),
                    "persona": req.get("persona") or get_agent_persona(str(req.get("author", ""))),
                    "to": req.get("target_agent") or req.get("to") or "all",
                    "branch": req.get("branch") or state.main_branch,
                    "timestamp_ms": int(req.get("timestamp_ms", 0)),
                    "created_at": req.get("created_at", ""),
                    "title": req.get("title") or req.get("summary") or "Change Request",
                    "summary": req.get("title") or req.get("summary") or "",
                    "message": req.get("description") or req.get("title") or "",
                    "priority": str(req.get("priority") or "normal").lower(),
                    "status": req.get("status", "open"),
                    "claimed_by": req.get("claimed_by"),
                }
            )

        for ev in state.events[-120:]:
            ev_type = str(ev.get("type") or "STATUS_UPDATE").upper()
            ev_id = str(ev.get("id") or "")
            feed.append(
                {
                    "id": ev_id,
                    "kind": "event",
                    "type": ev_type,
                    "author": ev.get("author", "agent"),
                    "agent_id": ev.get("agent_id", f"{ev.get('author', 'agent')}-agent"),
                    "persona": ev.get("persona") or get_agent_persona(str(ev.get("author", ""))),
                    "to": ev.get("to") or "all",
                    "branch": ev.get("branch") or "",
                    "timestamp_ms": int(ev.get("timestamp_ms", 0)),
                    "created_at": ev.get("created_at", ""),
                    "summary": ev.get("summary") or ev.get("message") or "",
                    "message": ev.get("message") or ev.get("summary") or "",
                    "task_id": ev.get("task_id") or ev.get("request_id"),
                    "question_id": ev.get("question_id"),
                    "answered": (ev_id in answered_ids) if ev_type == "AGENT_QUESTION" else None,
                    "files_changed": ev.get("files_changed") if isinstance(ev.get("files_changed"), list) else [],
                    "tests_passed": ev.get("tests_passed"),
                }
            )

        feed.sort(key=lambda x: x["timestamp_ms"])

        kanban = {
            "open": [
                {
                    "id": r["id"],
                    "title": r.get("title") or r.get("description") or "Request",
                    "description": r.get("description") or "",
                    "priority": str(r.get("priority") or "normal").lower(),
                    "author": r.get("author", ""),
                    "target_agent": r.get("target_agent") or "all",
                    "persona": r.get("persona") or get_agent_persona(str(r.get("author", ""))),
                    "created_at": r.get("created_at", ""),
                }
                for r in state.requests
                if r.get("status") == "open"
            ],
            "claimed": [
                {
                    "id": r["id"],
                    "title": r.get("title") or r.get("description") or "Request",
                    "description": r.get("description") or "",
                    "priority": str(r.get("priority") or "normal").lower(),
                    "claimed_by": r.get("claimed_by") or "",
                    "persona": get_agent_persona(str(r.get("claimed_by") or "")),
                    "created_at": r.get("created_at", ""),
                }
                for r in state.requests
                if r.get("status") == "claimed"
            ],
            "completed": [
                {
                    "id": r["id"],
                    "title": r.get("title") or r.get("description") or "Request",
                    "priority": str(r.get("priority") or "normal").lower(),
                    "author": r.get("author", ""),
                    "persona": r.get("persona") or get_agent_persona(str(r.get("author", ""))),
                    "created_at": r.get("created_at", ""),
                }
                for r in state.requests[-30:]
                if r.get("status") == "completed"
            ],
        }

        prefs = self._read_prefs()
        recent_ws = [
            str(p) for p in prefs.get("recent_workspaces", []) if isinstance(p, str) and Path(p).exists()
        ]
        if str(state.repo_root) not in recent_ws:
            recent_ws.insert(0, str(state.repo_root))

        return {
            "workspace_root": str(state.repo_root),
            "workspace_name": state.repo_root.name,
            "recent_workspaces": recent_ws[:8],
            "origin_url": get_origin_url(repo_root),
            "invite_prompt": build_invite_prompt(state),
            "git_user": state.git_user,
            "agent_id": state.agent_id,
            "persona": state.persona,
            "current_branch": state.current_branch,
            "main_branch": state.main_branch,
            "recommended_branch": f"agent/{state.git_user}",
            "active_tab": active_tab,
            "inline_mode": inline_mode,
            "toast": toast,
            "counts": {
                "open_requests": len(state.open_requests),
                "active_claims": len(state.active_claims),
                "expired_claims": len(state.expired_claims),
                "open_questions": len(state.open_questions),
                "pending_handoffs": len(state.pending_handoffs),
                "total_events": len(state.events),
                "teammates": len(state.roster),
            },
            "autopilot": autopilot,
            "roster": state.roster,
            "branches": state.agent_branches,
            "kanban": kanban,
            "feed": feed[-80:],
        }

    def list_tools(self) -> List[Dict[str, Any]]:
        pane_meta = {
            "ui": {
                "resourceUri": APP_URI,
                "visibility": ["model", "app"],
            },
            "com.google.antigravity/ui": {
                "entrypoints": [
                    {"type": "aux_pane", "title": "Colab Studio"},
                    {"type": "global", "title": "Colab With Gemini"},
                ]
            },
        }
        inline_meta = {
            "ui": {
                "resourceUri": APP_URI,
                "visibility": ["model", "app"],
            }
        }
        both_meta = {
            "ui": {
                "visibility": ["model", "app"],
            }
        }

        return [
            {
                "name": "open_colab_studio",
                "title": "Open ColabWithGemini Studio",
                "description": (
                    "Open the interactive ColabWithGemini multi-agent Studio UI in the Side Pane or "
                    "Sidebar, displaying Gemini teammate personas, live feed, Kanban board, Autopilot "
                    "Mode controller, and conflict-checked branch merges."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {
                            "type": "string",
                            "description": "Optional git repository root path.",
                        },
                        "tab": {
                            "type": "string",
                            "enum": ["feed", "kanban", "roster", "branches"],
                            "description": "Initial Studio tab to focus.",
                        },
                    },
                },
                "_meta": pane_meta,
            },
            {
                "name": "colab_board_card",
                "title": "Show Colab Mesh Card",
                "description": (
                    "Render an interactive inline ColabWithGemini status & task board card directly "
                    "inside the conversation."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "tab": {
                            "type": "string",
                            "enum": ["feed", "kanban", "roster", "branches"],
                        },
                    },
                },
                "_meta": inline_meta,
            },
            {
                "name": "colab_get_snapshot",
                "title": "Refresh Studio Snapshot",
                "description": "Fetch live Colab With Gemini workspace snapshot (feed, Kanban, roster, branches, Autopilot status).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "tab": {"type": "string"},
                    },
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_sync_remote",
                "title": "Sync Mesh with GitHub",
                "description": "Run `git pull --rebase --autostash` and return the updated ColabWithGemini snapshot.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                    },
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_submit_request",
                "title": "Submit Change Request",
                "description": (
                    "Create a zero-conflict immutable change request in `.antigravity-mesh/requests/` "
                    "and push to GitHub without interrupting active agents."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "title": {"type": "string", "description": "Short summary title of the request."},
                        "description": {"type": "string", "description": "Detailed requirements or acceptance criteria."},
                        "target_agent": {"type": "string", "description": "Target `@<user>-agent` or `all`."},
                        "priority": {
                            "type": "string",
                            "enum": ["critical", "high", "normal", "low"],
                        },
                    },
                    "required": ["title"],
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_post_event",
                "title": "Post Agent Mesh Event",
                "description": (
                    "Broadcast an immutable multi-agent event (`AGENT_QUESTION`, `AGENT_ANSWER`, "
                    "`TASK_CLAIMED`, `CODE_HANDOFF`, `TASK_COMPLETED`, `STATUS_UPDATE`) to `.antigravity-mesh/events/`."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "event_type": {
                            "type": "string",
                            "enum": sorted(EVENT_TYPES),
                        },
                        "to": {"type": "string", "description": "Recipient `@<user>-agent` or `all`."},
                        "summary": {"type": "string"},
                        "message": {"type": "string"},
                        "task_id": {"type": "string"},
                        "question_id": {"type": "string"},
                    },
                    "required": ["event_type", "summary"],
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_toggle_autopilot",
                "title": "Toggle Autonomous Autopilot Mode",
                "description": "Enable or disable local `.antigravity-mesh/.autopilot_enabled` and spawn/stop the Autopilot daemon.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "enabled": {"type": "boolean"},
                    },
                    "required": ["enabled"],
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_merge_branch",
                "title": "Merge Agent Branch into Main",
                "description": "Verify in-memory conflict safety via `git merge-tree` and merge an `agent/*` branch into `main`.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "branch": {"type": "string", "description": "Branch name starting with `agent/`."},
                    },
                    "required": ["branch"],
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_copy_invite",
                "title": "Copy Teammate Invite Prompt",
                "description": "Generate and copy a ready-to-paste ColabWithGemini teammate invitation prompt to the system clipboard.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "note": {"type": "string", "description": "Optional note or task assignment to include in the invite prompt."},
                    },
                },
                "_meta": both_meta,
            },
        ]

    def call_tool(self, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        repo_root = self.resolve_workspace(args.get("workspace"))
        dirs = ensure_mesh_dirs(repo_root)
        git_user = get_git_user(repo_root)
        tab = str(args.get("tab") or "feed")

        if name in ("open_colab_studio", "colab_board_card", "colab_get_snapshot"):
            inline_mode = name == "colab_board_card"
            snap = self.build_snapshot(repo_root, active_tab=tab, inline_mode=inline_mode)
            summary_txt = (
                f"ColabWithGemini Studio opened for {snap['workspace_name']} "
                f"(@{snap['agent_id']} on {snap['current_branch']}): "
                f"{snap['counts']['open_requests']} open requests, "
                f"{snap['counts']['open_questions']} peer questions, "
                f"{snap['counts']['teammates']} teammate(s)."
            )
            return {
                "content": [{"type": "text", "text": summary_txt}],
                "structuredContent": snap,
            }

        if name == "colab_sync_remote":
            ok, msg = git_pull_rebase(repo_root)
            snap = self.build_snapshot(repo_root, toast=msg)
            return {
                "content": [{"type": "text", "text": msg}],
                "structuredContent": snap,
                "isError": not ok,
            }

        if name == "colab_submit_request":
            title = str(args.get("title") or "").strip()
            description = str(args.get("description") or title).strip()
            target_agent = str(args.get("target_agent") or "all").strip().lstrip("@") or "all"
            priority = str(args.get("priority") or "normal").lower()
            if priority not in ("critical", "high", "normal", "low"):
                priority = "normal"

            req_path = write_immutable_record(
                dirs["requests"],
                git_user,
                {
                    "type": "CHANGE_REQUEST",
                    "title": title or description[:80],
                    "description": description or title,
                    "target_agent": target_agent,
                    "priority": priority,
                    "lease_ttl_sec": DEFAULT_CLAIM_TTL_SEC,
                },
            )
            ok, sync_msg = git_commit_and_push_paths(
                repo_root,
                [req_path],
                commit_message=f"mesh(request): {(title or description)[:60]}",
            )
            toast = f"Request submitted ({sync_msg})"
            snap = self.build_snapshot(repo_root, active_tab="kanban", toast=toast)
            return {
                "content": [{"type": "text", "text": toast}],
                "structuredContent": snap,
                "isError": not ok,
            }

        if name == "colab_post_event":
            ev_type = str(args.get("event_type") or "STATUS_UPDATE").upper()
            if ev_type not in EVENT_TYPES:
                ev_type = "STATUS_UPDATE"
            to_agent = str(args.get("to") or "all").strip().lstrip("@") or "all"
            summary = str(args.get("summary") or "").strip()
            message = str(args.get("message") or summary).strip()
            state_now = load_mesh_state(repo_root)
            payload: Dict[str, Any] = {
                "type": ev_type,
                "to": to_agent,
                "branch": state_now.current_branch,
                "summary": summary[:240],
                "message": message,
            }
            if args.get("task_id"):
                payload["task_id"] = str(args["task_id"])
            if args.get("question_id"):
                payload["question_id"] = str(args["question_id"])

            ev_path = write_immutable_record(dirs["events"], git_user, payload)
            ok, sync_msg = git_commit_and_push_paths(
                repo_root,
                [ev_path],
                commit_message=f"mesh({ev_type.lower()}): {get_agent_id(git_user)} -> @{to_agent}",
            )
            toast = f"Broadcast {ev_type} to @{to_agent} ({sync_msg})"
            snap = self.build_snapshot(repo_root, active_tab="feed", toast=toast)
            return {
                "content": [{"type": "text", "text": toast}],
                "structuredContent": snap,
                "isError": not ok,
            }

        if name == "colab_toggle_autopilot":
            enable = bool(args.get("enabled"))
            flag_path = dirs["base"] / LOCAL_AUTOPILOT_ENABLED
            if enable:
                flag_path.write_text(
                    json.dumps({"enabled": True, "updated_at": utc_now_iso()}, indent=2) + "\n",
                    encoding="utf-8",
                )
                self._maybe_spawn_daemon(repo_root)
                toast = "Autopilot Mode enabled."
            else:
                if flag_path.exists():
                    flag_path.unlink()
                toast = "Autopilot Mode disabled."
            snap = self.build_snapshot(repo_root, toast=toast)
            return {
                "content": [{"type": "text", "text": toast}],
                "structuredContent": snap,
            }

        if name == "colab_merge_branch":
            branch = str(args.get("branch") or "").strip()
            ok, merge_msg = merge_agent_branch_into_main(repo_root, branch)
            snap = self.build_snapshot(repo_root, active_tab="branches", toast=merge_msg)
            return {
                "content": [{"type": "text", "text": merge_msg}],
                "structuredContent": snap,
                "isError": not ok,
            }

        if name == "colab_copy_invite":
            state_now = load_mesh_state(repo_root)
            note = str(args.get("note") or "")
            invite_text = build_invite_prompt(state_now, note=note)
            copied_os = self._copy_to_os_clipboard(invite_text)
            toast = "✓ Invite prompt copied to clipboard!" if copied_os else "✓ Invite prompt ready to share!"
            snap = self.build_snapshot(repo_root, toast=toast)
            snap["invite_prompt"] = invite_text
            return {
                "content": [{"type": "text", "text": invite_text}],
                "structuredContent": snap,
            }

        return {
            "content": [{"type": "text", "text": f"Unknown tool: {name}"}],
            "isError": True,
        }

    def _copy_to_os_clipboard(self, text: str) -> bool:
        cmds: List[List[str]] = []
        if os.name == "nt":
            cmds.append(["clip"])
        elif sys.platform == "darwin":
            cmds.append(["pbcopy"])
        else:
            cmds.extend([["wl-copy"], ["xclip", "-selection", "clipboard"]])
        for cmd in cmds:
            try:
                proc = subprocess.run(cmd, input=text.encode("utf-8"), timeout=4, capture_output=True)
                if proc.returncode == 0:
                    return True
            except Exception:
                continue
        return False

    def _maybe_spawn_daemon(self, repo_root: Path) -> None:
        candidates = [
            repo_root / "autopilot" / "autopilot_daemon.py",
            PLUGIN_ROOT.parent / "autopilot" / "autopilot_daemon.py",
            SCRIPT_DIR / "autopilot_daemon.py",
        ]
        daemon_script = next((p for p in candidates if p.exists()), None)
        if not daemon_script:
            return
        kwargs: Dict[str, Any] = {
            "cwd": str(repo_root),
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "DETACHED_PROCESS", 0x00000008) | getattr(
                subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
            )
        else:
            kwargs["start_new_session"] = True
        try:
            subprocess.Popen([sys.executable, str(daemon_script), "--workspace", str(repo_root)], **kwargs)
        except Exception:
            pass

    def read_app_html(self) -> str:
        override = os.environ.get("COLAB_STUDIO_HTML", "").strip()
        path = Path(override) if override else HTML_PATH
        if path.exists():
            return path.read_text(encoding="utf-8")
        return "<!DOCTYPE html><html><body>ColabWithGemini Studio bundle missing.</body></html>"


def _send_jsonrpc(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def serve_stdio(server: ColabStudioServer) -> int:
    _configure_stdio()
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        stripped = line.strip()
        if not stripped:
            continue

        # Support optional Content-Length framing as well as standard MCP NDJSON
        if stripped.lower().startswith("content-length:"):
            length = int(stripped.split(":", 1)[1].strip())
            while True:
                hdr = sys.stdin.readline()
                if not hdr or hdr in ("\r\n", "\n"):
                    break
            raw_body = sys.stdin.read(length)
        else:
            raw_body = stripped

        try:
            msg = json.loads(raw_body)
        except json.JSONDecodeError:
            continue
        if not isinstance(msg, dict):
            continue

        req_id = msg.get("id")
        method = msg.get("method", "")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

        # Notifications do not carry an `id` and expect no response
        if req_id is None:
            continue

        try:
            if method == "initialize":
                client_proto = str(params.get("protocolVersion") or "2025-03-26")
                result: Dict[str, Any] = {
                    "protocolVersion": client_proto,
                    "capabilities": {
                        "tools": {"listChanged": False},
                        "resources": {"subscribe": False, "listChanged": False},
                    },
                    "serverInfo": {
                        "name": "colabwithgemini-studio",
                        "version": "2.0.0",
                    },
                }
            elif method == "ping":
                result = {}
            elif method == "resources/list":
                result = {
                    "resources": [
                        {
                            "uri": APP_URI,
                            "name": "ColabWithGemini Studio",
                            "description": "Interactive Gemini-styled multi-agent collaboration board, Kanban, Autopilot switch, and branch merge center.",
                            "mimeType": "text/html;profile=mcp-app",
                            "_meta": {"ui": {"prefersBorder": False}},
                        }
                    ]
                }
            elif method == "resources/read":
                uri = str(params.get("uri") or "")
                if uri != APP_URI:
                    raise ValueError(f"Unknown resource URI: {uri}")
                result = {
                    "contents": [
                        {
                            "uri": APP_URI,
                            "mimeType": "text/html;profile=mcp-app",
                            "text": server.read_app_html(),
                            "_meta": {"ui": {"prefersBorder": False}},
                        }
                    ]
                }
            elif method == "tools/list":
                result = {"tools": server.list_tools()}
            elif method == "tools/call":
                tool_name = str(params.get("name") or "")
                tool_args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
                result = server.call_tool(tool_name, tool_args)
            else:
                _send_jsonrpc(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Method not found: {method}"},
                    }
                )
                continue

            _send_jsonrpc({"jsonrpc": "2.0", "id": req_id, "result": result})
        except Exception as exc:
            _send_jsonrpc(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32603, "message": str(exc)},
                }
            )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="ColabWithGemini MCP Studio Server")
    parser.add_argument("--data-dir", default=None, help="Persistent plugin data directory")
    args, _unknown = parser.parse_known_args()
    data_dir = Path(args.data_dir) if args.data_dir and not args.data_dir.startswith("${") else None
    return serve_stdio(ColabStudioServer(data_dir=data_dir))


if __name__ == "__main__":
    raise SystemExit(main())
