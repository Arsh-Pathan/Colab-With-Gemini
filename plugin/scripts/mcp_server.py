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
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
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
    ensure_agent_branch,
    ensure_mesh_dirs,
    find_repo_root,
    get_agent_id,
    get_agent_persona,
    get_git_user,
    get_origin_url,
    git_commit_and_push_paths,
    git_pull_rebase,
    has_origin_remote,
    init_colab_mesh,
    is_git_repo,
    is_mesh_initialized,
    load_mesh_state,
    merge_agent_branch_into_main,
    run_doctor,
    run_git,
    utc_now_iso,
    write_immutable_record,
)

APP_URI = "ui://colabwithgemini/studio.html"
HTML_PATH = PLUGIN_ROOT / "assets" / "colab_app.html"

VALID_EXECUTION_MODES = ("turbo", "auto", "accept-edits", "plan")

FALLBACK_MODELS: List[Dict[str, str]] = [
    {"id": "gemini-4-hydrogen-high", "name": "Gemini 4 Hydrogen", "tier": "High", "label": "Gemini 4 Hydrogen (High)", "group": "Gemini 4"},
    {"id": "gemini-4-hydrogen-xhigh", "name": "Gemini 4 Hydrogen", "tier": "XHigh", "label": "Gemini 4 Hydrogen (XHigh)", "group": "Gemini 4"},
    {"id": "gemini-4-hydrogen-medium", "name": "Gemini 4 Hydrogen", "tier": "Medium", "label": "Gemini 4 Hydrogen (Medium)", "group": "Gemini 4"},
    {"id": "gemini-4-neon-high", "name": "Gemini 4 Neon", "tier": "High", "label": "Gemini 4 Neon (High)", "group": "Gemini 4"},
    {"id": "gemini-4-neon-xhigh", "name": "Gemini 4 Neon", "tier": "XHigh", "label": "Gemini 4 Neon (XHigh)", "group": "Gemini 4"},
    {"id": "gemini-4-carbon-medium", "name": "Gemini 4 Carbon", "tier": "Medium", "label": "Gemini 4 Carbon (Medium)", "group": "Gemini 4"},
    {"id": "gemini-4-carbon-high", "name": "Gemini 4 Carbon", "tier": "High", "label": "Gemini 4 Carbon (High)", "group": "Gemini 4"},
    {"id": "gemini-pro-orchestrator-neon", "name": "Orchestrator", "tier": "Neon", "label": "Orchestrator (Neon)", "group": "Orchestrator"},
    {"id": "gemini-pro-orchestrator", "name": "Orchestrator", "tier": "Carbon", "label": "Orchestrator (Carbon)", "group": "Orchestrator"},
    {"id": "claude-sonnet-5-5-high", "name": "Claude Sonnet 5.5", "tier": "High", "label": "Claude Sonnet 5.5 (High)", "group": "Claude"},
    {"id": "claude-opus-5-5-high", "name": "Claude Opus 5.5", "tier": "High", "label": "Claude Opus 5.5 (High)", "group": "Claude"},
]


def _classify_model_entry(model_id: str, label: str) -> Dict[str, str]:
    clean_label = label.strip() or model_id
    match = re.match(r"^(.*?)\s*\(([^)]+)\)\s*$", clean_label)
    if match:
        name = match.group(1).strip()
        tier = match.group(2).strip()
    else:
        name = clean_label
        tier = ""
    low_id = model_id.lower()
    if "orchestrator" in low_id:
        group = "Orchestrator"
    elif low_id.startswith("gemini-"):
        group = "Gemini 4"
    elif low_id.startswith("claude-"):
        group = "Claude"
    else:
        group = "Models"
    return {
        "id": model_id,
        "name": name,
        "tier": tier,
        "label": clean_label,
        "group": group,
    }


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
        self._cached_models: Optional[List[Dict[str, str]]] = None
        self._daemon_procs: Dict[str, subprocess.Popen[bytes]] = {}

    def _get_available_models(self) -> List[Dict[str, str]]:
        if self._cached_models is not None:
            return self._cached_models

        agy_bin = shutil.which("agy")
        parsed: List[Dict[str, str]] = []
        if agy_bin:
            try:
                proc = subprocess.run(
                    [agy_bin, "models"],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=8,
                )
                if proc.returncode == 0 and proc.stdout:
                    for raw_line in proc.stdout.splitlines():
                        line = raw_line.strip()
                        if not line or line.lower().startswith("fetching ") or line.lower().startswith("available "):
                            continue
                        parts = line.split("\t", 1) if "\t" in line else re.split(r"\s{2,}", line, maxsplit=1)
                        if len(parts) == 2 and parts[0].strip() and " " not in parts[0].strip():
                            parsed.append(_classify_model_entry(parts[0].strip(), parts[1].strip()))
            except Exception:
                pass

        self._cached_models = parsed if parsed else [dict(m) for m in FALLBACK_MODELS]
        return self._cached_models

    def _chat_file(self, repo_root: Path) -> Path:
        base = self.data_dir if self.data_dir else (Path.home() / ".antigravity-mesh-studio")
        ws_hash = hashlib.sha1(str(repo_root.resolve()).encode("utf-8")).hexdigest()[:16]
        return base / "chats" / f"{ws_hash}.json"

    def _load_chat_state(self, repo_root: Path) -> Dict[str, Any]:
        models = self._get_available_models()
        default_model = (
            "gemini-4-hydrogen-high"
            if any(m["id"] == "gemini-4-hydrogen-high" for m in models)
            else models[0]["id"]
        )
        default_state: Dict[str, Any] = {
            "conversation_id": None,
            "selected_model": default_model,
            "execution_mode": "turbo",
            "messages": [],
        }
        path = self._chat_file(repo_root)
        if not path.exists():
            return default_state
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(loaded, dict):
                return default_state
            sel_model = str(loaded.get("selected_model") or default_model)
            exec_mode = str(loaded.get("execution_mode") or "turbo").lower()
            if exec_mode not in VALID_EXECUTION_MODES:
                exec_mode = "turbo"
            messages = loaded.get("messages")
            if not isinstance(messages, list):
                messages = []
            conv_id = loaded.get("conversation_id")
            return {
                "conversation_id": str(conv_id) if isinstance(conv_id, str) and conv_id.strip() else None,
                "selected_model": sel_model,
                "execution_mode": exec_mode,
                "messages": messages[-60:],
            }
        except Exception:
            return default_state

    def _save_chat_state(self, repo_root: Path, chat_state: Dict[str, Any]) -> None:
        path = self._chat_file(repo_root)
        path.parent.mkdir(parents=True, exist_ok=True)
        trimmed = {
            "conversation_id": chat_state.get("conversation_id"),
            "selected_model": chat_state.get("selected_model") or "gemini-4-hydrogen-high",
            "execution_mode": chat_state.get("execution_mode") or "turbo",
            "messages": list(chat_state.get("messages") or [])[-60:],
            "updated_at": utc_now_iso(),
        }
        path.write_text(json.dumps(trimmed, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    def _invoke_agy_chat(
        self,
        repo_root: Path,
        message: str,
        model: str,
        execution_mode: str,
        conversation_id: Optional[str],
        state: Any,
    ) -> Dict[str, Any]:
        agy_bin = shutil.which("agy")
        if not agy_bin:
            return {
                "ok": False,
                "conversation_id": conversation_id,
                "response": "`agy` CLI was not found on PATH. Ensure Antigravity CLI (`agy`) is installed to run interactive model turns.",
                "duration_seconds": 0.0,
            }

        if conversation_id:
            prompt = message
        else:
            peers = ", ".join(f"@{m['agent_id']}" for m in (state.roster or [])) or f"@{state.agent_id}"
            prompt = (
                f"[Colab With Gemini Context | workspace={repo_root.name} | branch={state.current_branch} "
                f"| you=@{state.agent_id} | teammates={peers} | open_requests={len(state.open_requests)} "
                f"| open_questions={len(state.open_questions)}]\n\n{message}"
            )

        cmd: List[str] = [
            agy_bin,
            "-p",
            prompt,
            "--output-format",
            "json",
            "--model",
            model,
            "--print-timeout",
            "180s",
        ]
        if execution_mode == "turbo":
            cmd.extend(["--mode", "auto", "--dangerously-skip-permissions"])
        else:
            cmd.extend(["--mode", execution_mode])
        if conversation_id:
            cmd.extend(["--conversation", conversation_id])

        started = time.monotonic()
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(repo_root),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=190,
            )
        except subprocess.TimeoutExpired:
            return {
                "ok": False,
                "conversation_id": conversation_id,
                "response": "Request timed out after 180s while waiting for Antigravity.",
                "duration_seconds": round(time.monotonic() - started, 2),
            }
        except Exception as exc:
            return {
                "ok": False,
                "conversation_id": conversation_id,
                "response": f"Failed to invoke `agy`: {exc}",
                "duration_seconds": round(time.monotonic() - started, 2),
            }

        duration = round(time.monotonic() - started, 2)
        stdout = (proc.stdout or "").strip()
        stderr = (proc.stderr or "").strip()

        parsed_json: Optional[Dict[str, Any]] = None
        if stdout:
            try:
                candidate = json.loads(stdout)
                if isinstance(candidate, dict):
                    parsed_json = candidate
            except Exception:
                for line in reversed(stdout.splitlines()):
                    sline = line.strip()
                    if sline.startswith("{") and sline.endswith("}"):
                        try:
                            candidate = json.loads(sline)
                            if isinstance(candidate, dict):
                                parsed_json = candidate
                                break
                        except Exception:
                            continue

        if parsed_json:
            new_conv_id = str(parsed_json.get("conversation_id") or conversation_id or "").strip() or None
            resp_text = str(parsed_json.get("response") or "").strip()
            dur_val = float(parsed_json.get("duration_seconds") or duration)
            status_val = str(parsed_json.get("status") or "SUCCESS").upper()
            if proc.returncode == 0 and status_val != "ERROR":
                return {
                    "ok": True,
                    "conversation_id": new_conv_id,
                    "response": resp_text or "(Completed with empty response)",
                    "duration_seconds": round(dur_val, 2),
                    "usage": parsed_json.get("usage"),
                }
            return {
                "ok": False,
                "conversation_id": new_conv_id,
                "response": resp_text or stderr or f"Antigravity returned status {status_val} (exit {proc.returncode}).",
                "duration_seconds": round(dur_val, 2),
            }

        if proc.returncode == 0 and stdout:
            return {
                "ok": True,
                "conversation_id": conversation_id,
                "response": stdout,
                "duration_seconds": duration,
            }

        return {
            "ok": False,
            "conversation_id": conversation_id,
            "response": stderr or stdout or f"`agy` exited with code {proc.returncode}.",
            "duration_seconds": duration,
        }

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
        if requested and requested.strip():
            req_path = Path(requested.strip())
            if req_path.exists():
                if req_path.is_file():
                    req_path = req_path.parent
                if req_path.is_dir():
                    root = find_repo_root(req_path)
                    self._remember_workspace(root)
                    return root

        candidates: List[Path] = []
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
        active_tab: str = "agents",
        inline_mode: bool = False,
        toast: Optional[str] = None,
        doctor: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        state = load_mesh_state(repo_root)
        autopilot = self._read_autopilot_status(repo_root, state.agent_id, state.current_branch)
        models = self._get_available_models()
        chat_state = self._load_chat_state(repo_root)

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

        git_repo_flag = is_git_repo(state.repo_root)
        setup_warnings: List[str] = []
        if git_repo_flag:
            email_proc = run_git(state.repo_root, ["config", "user.email"])
            if email_proc.returncode != 0 or not email_proc.stdout.strip():
                setup_warnings.append(
                    'Git email is unset — commits will fail. Run: git config user.email "you@example.com"'
                )
            name_proc = run_git(state.repo_root, ["config", "user.name"])
            if name_proc.returncode != 0 or not name_proc.stdout.strip():
                setup_warnings.append(
                    'Git user.name is unset. Run: git config user.name "<your-handle>"'
                )

        return {
            "workspace_root": str(state.repo_root),
            "workspace_name": state.repo_root.name,
            "is_git_repo": git_repo_flag,
            "mesh_initialized": is_mesh_initialized(state.repo_root),
            "has_origin": has_origin_remote(state.repo_root),
            "setup_warnings": setup_warnings,
            "doctor": doctor,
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
            "models": models,
            "chat": chat_state,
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
                    "Sidebar. IMPORTANT: always pass `workspace` set to the user's currently active project root path."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {
                            "type": "string",
                            "description": "Absolute path to the user's active git repository / workspace root.",
                        },
                        "tab": {
                            "type": "string",
                            "enum": ["agents", "tasks", "branches", "feed", "kanban", "roster"],
                            "description": "Initial right-panel tab to focus.",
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
                            "enum": ["agents", "tasks", "branches", "feed", "kanban", "roster"],
                        },
                    },
                },
                "_meta": inline_meta,
            },
            {
                "name": "colab_chat_send",
                "title": "Send Colab Chat Turn",
                "description": (
                    "Send a normal Antigravity interactive chat message using the selected Gemini/Claude model "
                    "and execution mode, automatically notifying mentioned `@agent` teammates on the mesh."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "message": {"type": "string", "description": "User prompt or @agent collaborative prompt."},
                        "model": {"type": "string", "description": "Model ID from `agy models`."},
                        "execution_mode": {
                            "type": "string",
                            "enum": ["turbo", "auto", "accept-edits", "plan"],
                            "description": "Antigravity execution permission mode.",
                        },
                        "broadcast_to": {
                            "type": "string",
                            "description": "Optional teammate `@agent` handle or `all` to also post an AGENT_QUESTION event.",
                        },
                    },
                    "required": ["message"],
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_new_chat",
                "title": "Start New Colab Chat",
                "description": "Clear the active Colab Studio chat conversation while keeping teammate mesh state intact.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "model": {"type": "string"},
                        "execution_mode": {
                            "type": "string",
                            "enum": ["turbo", "auto", "accept-edits", "plan"],
                        },
                    },
                },
                "_meta": both_meta,
            },
            {
                "name": "colab_get_snapshot",
                "title": "Refresh Studio Snapshot",
                "description": (
                    "Fetch live Colab With Gemini workspace snapshot and optionally perform 1-click "
                    "mesh actions (init_mesh, switch_agent_branch, claim_task, release_task, complete_task, toggle_autopilot)."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                        "tab": {"type": "string"},
                        "action": {
                            "type": "string",
                            "enum": [
                                "snapshot",
                                "init_mesh",
                                "switch_agent_branch",
                                "claim_task",
                                "release_task",
                                "complete_task",
                                "toggle_autopilot",
                                "run_doctor",
                            ],
                            "description": "Optional Studio action to perform before returning the snapshot.",
                        },
                        "enabled": {"type": "boolean"},
                        "task_id": {"type": "string"},
                        "summary": {"type": "string"},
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
            {
                "name": "colab_doctor",
                "title": "Run Colab With Gemini Diagnostics",
                "description": "Verify git user.name/user.email, agent/* branch isolation, Python runtime, opt-in mesh state, and installed plugin sync.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": {"type": "string"},
                    },
                },
                "_meta": both_meta,
            },
        ]

    def _set_autopilot_enabled(self, repo_root: Path, git_user: str, enable: bool) -> str:
        dirs = ensure_mesh_dirs(repo_root)
        flag_path = dirs["base"] / LOCAL_AUTOPILOT_ENABLED
        status_path = dirs["base"] / LOCAL_AUTOPILOT_STATUS
        if enable:
            flag_path.write_text(
                json.dumps({"enabled": True, "updated_at": utc_now_iso()}, indent=2) + "\n",
                encoding="utf-8",
            )
            self._maybe_spawn_daemon(repo_root)
            return "Autopilot Mode enabled."
        if flag_path.exists():
            flag_path.unlink()
        ws_key = str(repo_root.resolve())
        proc = self._daemon_procs.pop(ws_key, None)
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                pass
        if status_path.exists():
            try:
                cur = json.loads(status_path.read_text(encoding="utf-8"))
                if isinstance(cur, dict):
                    cur["state"] = "Stopped"
                    cur["updated_at"] = utc_now_iso()
                    status_path.write_text(json.dumps(cur, indent=2) + "\n", encoding="utf-8")
            except Exception:
                pass
        return "Autopilot Mode disabled."

    def _handle_snapshot_action(
        self,
        repo_root: Path,
        git_user: str,
        args: Dict[str, Any],
    ) -> tuple[bool, Optional[str]]:
        action = str(args.get("action") or "snapshot").strip().lower()
        if action in ("", "snapshot"):
            return True, None
        if action == "toggle_autopilot":
            return True, self._set_autopilot_enabled(repo_root, git_user, bool(args.get("enabled")))
        if action == "init_mesh":
            return init_colab_mesh(repo_root)
        if action == "switch_agent_branch":
            return ensure_agent_branch(repo_root, git_user)

        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return False, f"Missing task_id for action '{action}'."

        dirs = ensure_mesh_dirs(repo_root)
        state_now = load_mesh_state(repo_root)

        if action == "claim_task":
            claim_path = write_immutable_record(
                dirs["claims"],
                git_user,
                {
                    "type": "TASK_CLAIMED",
                    "target_id": task_id,
                    "task_id": task_id,
                    "branch": state_now.current_branch,
                    "lease_ttl_sec": DEFAULT_CLAIM_TTL_SEC,
                },
            )
            ok, sync_msg = git_commit_and_push_paths(
                repo_root,
                [claim_path],
                commit_message=f"mesh(claim): {state_now.agent_id} claimed {task_id}",
            )
            return ok, f"Claimed {task_id} ({sync_msg})"

        if action == "release_task":
            ev_path = write_immutable_record(
                dirs["events"],
                git_user,
                {
                    "type": "CLAIM_RELEASED",
                    "to": "all",
                    "task_id": task_id,
                    "branch": state_now.current_branch,
                    "summary": f"Released claim on {task_id}",
                    "message": f"@{state_now.agent_id} released claim on {task_id}.",
                },
            )
            ok, sync_msg = git_commit_and_push_paths(
                repo_root,
                [ev_path],
                commit_message=f"mesh(release): {state_now.agent_id} released {task_id}",
            )
            return ok, f"Released {task_id} ({sync_msg})"

        if action == "complete_task":
            summary = str(args.get("summary") or f"Completed {task_id}").strip()
            ev_path = write_immutable_record(
                dirs["events"],
                git_user,
                {
                    "type": "TASK_COMPLETED",
                    "to": "all",
                    "task_id": task_id,
                    "branch": state_now.current_branch,
                    "summary": summary[:240],
                    "message": summary,
                },
            )
            ok, sync_msg = git_commit_and_push_paths(
                repo_root,
                [ev_path],
                commit_message=f"mesh(complete): {state_now.agent_id} completed {task_id}",
            )
            return ok, f"Marked {task_id} done ({sync_msg})"

        return False, f"Unknown snapshot action: {action}"

    def call_tool(self, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        repo_root = self.resolve_workspace(args.get("workspace"))
        git_user = get_git_user(repo_root)
        tab = str(args.get("tab") or "agents")

        if name == "colab_new_chat":
            chat = self._load_chat_state(repo_root)
            if args.get("model"):
                chat["selected_model"] = str(args["model"]).strip()
            if args.get("execution_mode"):
                mode = str(args["execution_mode"]).strip().lower()
                if mode in VALID_EXECUTION_MODES:
                    chat["execution_mode"] = mode
            chat["conversation_id"] = None
            chat["messages"] = []
            self._save_chat_state(repo_root, chat)
            snap = self.build_snapshot(repo_root, active_tab=tab, toast="Started a new chat")
            return {
                "content": [{"type": "text", "text": "Started a new chat."}],
                "structuredContent": snap,
            }

        if name == "colab_chat_send":
            message = str(args.get("message") or "").strip()
            if not message:
                snap = self.build_snapshot(repo_root, active_tab=tab, toast="Enter a message first")
                return {
                    "content": [{"type": "text", "text": "Message is empty."}],
                    "structuredContent": snap,
                    "isError": True,
                }

            chat = self._load_chat_state(repo_root)
            models = self._get_available_models()
            model = str(args.get("model") or chat.get("selected_model") or "gemini-4-hydrogen-high").strip()
            exec_mode = str(args.get("execution_mode") or chat.get("execution_mode") or "turbo").strip().lower()
            if exec_mode not in VALID_EXECUTION_MODES:
                exec_mode = "turbo"

            state_now = load_mesh_state(repo_root)
            known_peers = {
                str(m.get("agent_id") or "").lower(): str(m.get("agent_id") or "")
                for m in (state_now.roster or [])
                if m.get("agent_id") and str(m.get("agent_id")) != state_now.agent_id
            }
            raw_mentions = re.findall(r"@([a-zA-Z0-9_-]+)", message)
            matched_peers: List[str] = []
            for raw_m in raw_mentions:
                low_m = raw_m.lower()
                if low_m in known_peers and known_peers[low_m] not in matched_peers:
                    matched_peers.append(known_peers[low_m])

            explicit_to = str(args.get("broadcast_to") or "").strip().lstrip("@")
            broadcast_target: Optional[str] = None
            if explicit_to:
                broadcast_target = explicit_to
            elif matched_peers:
                broadcast_target = matched_peers[0]

            mesh_note = None
            if broadcast_target:
                dirs = ensure_mesh_dirs(repo_root)
                ev_path = write_immutable_record(
                    dirs["events"],
                    git_user,
                    {
                        "type": "AGENT_QUESTION",
                        "to": broadcast_target,
                        "branch": state_now.current_branch,
                        "summary": message.splitlines()[0][:200],
                        "message": message,
                    },
                )
                ok_push, sync_msg = git_commit_and_push_paths(
                    repo_root,
                    [ev_path],
                    commit_message=f"mesh(chat): {state_now.agent_id} -> @{broadcast_target}",
                )
                mesh_note = f"Shared with @{broadcast_target} ({sync_msg})" if ok_push else f"Queued for @{broadcast_target} ({sync_msg})"

            now_stamp = int(time.time() * 1000)
            user_turn = {
                "id": f"msg-{now_stamp}-{uuid.uuid4().hex[:6]}",
                "role": "user",
                "content": message,
                "model": model,
                "mode": exec_mode,
                "mentions": matched_peers,
                "broadcast_to": broadcast_target,
                "timestamp_ms": now_stamp,
                "created_at": utc_now_iso(),
            }
            chat["selected_model"] = model
            chat["execution_mode"] = exec_mode
            chat["messages"] = (list(chat.get("messages") or []) + [user_turn])[-60:]
            self._save_chat_state(repo_root, chat)

            result = self._invoke_agy_chat(
                repo_root=repo_root,
                message=message,
                model=model,
                execution_mode=exec_mode,
                conversation_id=chat.get("conversation_id"),
                state=state_now,
            )

            if result.get("conversation_id"):
                chat["conversation_id"] = result["conversation_id"]

            model_meta = next((m for m in models if m["id"] == model), None)
            assistant_turn = {
                "id": f"msg-{int(time.time() * 1000)}-{uuid.uuid4().hex[:6]}",
                "role": "assistant",
                "content": str(result.get("response") or ""),
                "model": model,
                "model_label": model_meta["label"] if model_meta else model,
                "mode": exec_mode,
                "duration_seconds": result.get("duration_seconds", 0.0),
                "is_error": not bool(result.get("ok")),
                "timestamp_ms": int(time.time() * 1000),
                "created_at": utc_now_iso(),
            }
            chat["messages"] = (list(chat.get("messages") or []) + [assistant_turn])[-60:]
            self._save_chat_state(repo_root, chat)

            snap = self.build_snapshot(repo_root, active_tab=tab, toast=mesh_note)
            return {
                "content": [{"type": "text", "text": assistant_turn["content"]}],
                "structuredContent": snap,
                "isError": not bool(result.get("ok")),
            }

        if name in ("open_colab_studio", "colab_board_card", "colab_get_snapshot"):
            inline_mode = name == "colab_board_card"
            action_ok = True
            toast_msg: Optional[str] = None
            doctor_report: Optional[Dict[str, Any]] = None
            if name == "colab_get_snapshot":
                action = str(args.get("action") or "snapshot").strip().lower()
                if action == "run_doctor":
                    doctor_report = run_doctor(repo_root)
                    action_ok = True
                    warn_count = len(doctor_report.get("warnings") or [])
                    toast_msg = (
                        "All health checks passed."
                        if warn_count == 0
                        else f"Doctor found {warn_count} warning(s)."
                    )
                else:
                    action_ok, toast_msg = self._handle_snapshot_action(repo_root, git_user, args)
            snap = self.build_snapshot(
                repo_root,
                active_tab=tab,
                inline_mode=inline_mode,
                toast=toast_msg,
                doctor=doctor_report,
            )
            summary_txt = toast_msg or (
                f"ColabWithGemini Studio opened for {snap['workspace_name']} "
                f"(@{snap['agent_id']} on {snap['current_branch']}): "
                f"{snap['counts']['open_requests']} open requests, "
                f"{snap['counts']['open_questions']} peer questions, "
                f"{snap['counts']['teammates']} teammate(s)."
            )
            return {
                "content": [{"type": "text", "text": summary_txt}],
                "structuredContent": snap,
                "isError": not action_ok,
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
            dirs = ensure_mesh_dirs(repo_root)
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
            dirs = ensure_mesh_dirs(repo_root)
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
            toast = self._set_autopilot_enabled(repo_root, git_user, bool(args.get("enabled")))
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

        if name == "colab_doctor":
            report = run_doctor(repo_root)
            lines = [f"ColabWithGemini Doctor ({report['status']}) for {report['repo_root']}:"]
            for chk in report["checks"]:
                tag = "OK" if chk["ok"] else "WARN"
                lines.append(f"- [{tag}] {chk['name']}: {chk['detail']}")
            return {
                "content": [{"type": "text", "text": "\n".join(lines)}],
                "structuredContent": report,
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
            ws_key = str(repo_root.resolve())
            existing = self._daemon_procs.get(ws_key)
            if existing is not None and existing.poll() is None:
                return
            proc = subprocess.Popen([sys.executable, str(daemon_script), "--workspace", str(repo_root)], **kwargs)
            self._daemon_procs[ws_key] = proc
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
