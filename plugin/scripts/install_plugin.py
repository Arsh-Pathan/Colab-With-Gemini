#!/usr/bin/env python3
"""
Cross-platform installer & updater for the Colab With Gemini Antigravity plugin.

Solves two common setup issues:
1. Windows `agy plugin install` `Access is denied` errors during directory rename.
2. Windows `python3` Microsoft Store App Execution Alias stubs by binding the
   installed `hooks.json` and `mcp_config.json` to the verified Python executable.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Optional


SCRIPT_DIR = Path(__file__).resolve().parent
PLUGIN_SRC_DIR = SCRIPT_DIR.parent


def _resolve_target_dir(custom_target: Optional[str]) -> Path:
    if custom_target:
        return Path(custom_target).expanduser().resolve()
    return (Path.home() / ".gemini" / "config" / "plugins" / "colabwithgemini").resolve()


def _patch_python_command(target_dir: Path, python_exe: str) -> None:
    """Update installed hooks.json and mcp_config.json to invoke the verified Python binary."""
    quoted_exe = f'"{python_exe}"' if (" " in python_exe or "\\" in python_exe) else python_exe

    hooks_path = target_dir / "hooks.json"
    if hooks_path.exists():
        hooks_data = json.loads(hooks_path.read_text(encoding="utf-8"))
        for hook_cfg in hooks_data.values():
            if not isinstance(hook_cfg, dict):
                continue
            for event_list in hook_cfg.values():
                if not isinstance(event_list, list):
                    continue
                for handler in event_list:
                    if isinstance(handler, dict) and isinstance(handler.get("command"), str):
                        cmd = handler["command"]
                        if cmd.startswith("python3 "):
                            handler["command"] = f"{quoted_exe} {cmd[len('python3 '):]}"
                        elif cmd.startswith("python "):
                            handler["command"] = f"{quoted_exe} {cmd[len('python '):]}"
        hooks_path.write_text(json.dumps(hooks_data, indent=2) + "\n", encoding="utf-8")

    mcp_path = target_dir / "mcp_config.json"
    if mcp_path.exists():
        mcp_data = json.loads(mcp_path.read_text(encoding="utf-8"))
        servers = mcp_data.get("mcpServers")
        if isinstance(servers, dict):
            for srv in servers.values():
                if isinstance(srv, dict) and srv.get("command") in ("python3", "python"):
                    srv["command"] = python_exe
        mcp_path.write_text(json.dumps(mcp_data, indent=2) + "\n", encoding="utf-8")


def install_plugin(
    target_dir: Path,
    python_exe: Optional[str] = None,
    enable_via_agy: bool = True,
) -> Path:
    """Copy plugin/ to target_dir, patch Python executable, and optionally validate/enable via agy."""
    resolved_python = python_exe or sys.executable
    target_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(
        PLUGIN_SRC_DIR,
        target_dir,
        dirs_exist_ok=True,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".pytest_cache"),
    )
    _patch_python_command(target_dir, resolved_python)

    agy_bin = shutil.which("agy")
    if enable_via_agy and agy_bin:
        subprocess.run([agy_bin, "plugin", "validate", str(target_dir), "--strict"], capture_output=True, text=True)
        subprocess.run([agy_bin, "plugin", "enable", "colabwithgemini"], capture_output=True, text=True)

    return target_dir


def main() -> int:
    parser = argparse.ArgumentParser(description="Install or refresh the Colab With Gemini Antigravity plugin")
    parser.add_argument("--target", help="Override target plugin directory")
    parser.add_argument("--no-enable", action="store_true", help="Skip running `agy plugin enable`")
    parser.add_argument("--workspace", help="Optional git repository path to run doctor checks against")
    args = parser.parse_args()

    target = _resolve_target_dir(args.target)
    installed = install_plugin(target, enable_via_agy=not args.no_enable)
    print(f"[colabwithgemini] Installed plugin to: {installed}")
    print(f"[colabwithgemini] Configured Python executable: {sys.executable}")

    if str(SCRIPT_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPT_DIR))
    try:
        from mesh_core import find_repo_root, run_doctor  # noqa: E402

        ws_path = Path(args.workspace) if args.workspace else PLUGIN_SRC_DIR.parent
        repo_root = find_repo_root(ws_path)
        report = run_doctor(repo_root)
        print(f"[colabwithgemini] Doctor status: {report['status']} ({len(report['warnings'])} warning(s))")
        for check in report["checks"]:
            icon = "OK" if check["ok"] else "WARN"
            print(f"  [{icon}] {check['name']}: {check['detail']}")
    except Exception as exc:
        print(f"[colabwithgemini] Doctor check skipped: {exc}", file=sys.stderr)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
