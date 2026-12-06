#!/usr/bin/env python3
"""
Core zero-conflict storage, Git synchronization, lease-aware state aggregation,
in-memory conflict detection, and Gemini persona engine for ColabWithGemini.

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

import hashlib
import json
import os
import random
import re
import shutil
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

DEFAULT_CLAIM_TTL_SEC = 1800  # 30 minutes default claim lease

EVENT_TYPES = {
    "TASK_CLAIMED",
    "CLAIM_RELEASED",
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

GEMINI_PERSONAS: List[Dict[str, str]] = [
    {
        "key": "sapphire",
        "title": "Sapphire Spark",
        "role": "Celestial Architect",
        "primary": "#4285F4",
        "accent": "#60A5FA",
        "glow": "rgba(66, 133, 244, 0.24)",
        "glyph": "✦",
    },
    {
        "key": "iris",
        "title": "Cosmic Iris",
        "role": "Constellation Weaver",
        "primary": "#9B72CB",
        "accent": "#C084FC",
        "glow": "rgba(155, 114, 203, 0.24)",
        "glyph": "✧",
    },
    {
        "key": "coral",
        "title": "Coral Nova",
        "role": "Velocity Pioneer",
        "primary": "#D96570",
        "accent": "#FB7185",
        "glow": "rgba(217, 101, 112, 0.24)",
        "glyph": "✺",
    },
    {
        "key": "mint",
        "title": "Mint Pulse",
        "role": "Systems Guardian",
        "primary": "#34A853",
        "accent": "#34D399",
        "glow": "rgba(52, 168, 83, 0.24)",
        "glyph": "❖",
    },
    {
        "key": "solar",
        "title": "Solar Flare",
        "role": "Precision Navigator",
        "primary": "#FBBC04",
        "accent": "#FBBF24",
        "glow": "rgba(251, 188, 4, 0.24)",
        "glyph": "✴",
    },
    {
        "key": "cyan",
        "title": "Cyan Orbit",
        "role": "Protocol Pathfinder",
        "primary": "#24C1E0",
        "accent": "#38BDF8",
        "glow": "rgba(36, 193, 224, 0.24)",
        "glyph": "✵",
    },
]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def now_ms() -> int:
    return int(time.time() * 1000)


def sanitize_slug(raw: str, fallback: str = "agent") -> str:
    cleaned = re.sub(r"[^a-z0-9_-]+", "-", raw.strip().lower()).strip("-_")
    return cleaned or fallback


def get_agent_persona(identifier: str) -> Dict[str, str]:
    """Deterministically assign a Google-Gemini-inspired color persona & character."""
    slug = sanitize_slug(identifier.replace("-agent", ""), fallback="gemini")
    digest = hashlib.sha256(slug.encode("utf-8")).digest()
    idx = digest[0] % len(GEMINI_PERSONAS)
    persona = dict(GEMINI_PERSONAS[idx])
    persona["slug"] = slug
    return persona


def _atomic_replace_with_retry(src: str, dst: Path, retries: int = 6) -> None:
    """Windows/OneDrive-safe atomic file replacement with backoff on transient locks."""
    last_exc: Optional[Exception] = None
    for attempt in range(retries):
        try:
            os.replace(src, dst)
            return
        except PermissionError as exc:
            last_exc = exc
            time.sleep(0.05 * (attempt + 1) + random.uniform(0.0, 0.03))
    if last_exc is not None:
        raise last_exc


atomic_replace_with_retry = _atomic_replace_with_retry

_CACHE_MAX_ENTRIES = 64
_MERGE_TREE_CACHE: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
_CROSS_BRANCH_CACHE: Dict[Tuple[str, Tuple[Tuple[str, str], ...]], Dict[str, List[Dict[str, Any]]]] = {}


def run_git(
    repo_root: Path,
    args: List[str],
    check: bool = False,
    timeout: int = 30,
    env_extra: Optional[Dict[str, str]] = None,
    lock_retries: int = 4,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    if env_extra:
        env.update(env_extra)

    proc: Optional[subprocess.CompletedProcess[str]] = None
    for attempt in range(lock_retries + 1):
        proc = subprocess.run(
            ["git", "-C", str(repo_root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env=env,
        )
        if proc.returncode == 0:
            break
        combined_err = f"{proc.stderr}\n{proc.stdout}"
        if "index.lock" in combined_err and attempt < lock_retries:
            time.sleep(0.12 * (attempt + 1) + random.uniform(0.0, 0.08))
            continue
        break

    assert proc is not None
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
    proc = run_git(repo_root, ["symbolic-ref", "--short", "HEAD"])
    if proc.returncode == 0 and proc.stdout.strip():
        return proc.stdout.strip()
    return "main"


def get_main_branch(repo_root: Path) -> str:
    for candidate in ("main", "master"):
        if run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/heads/{candidate}"]).returncode == 0:
            return candidate
        if run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/remotes/origin/{candidate}"]).returncode == 0:
            return candidate
    return "main"


def is_git_repo(repo_root: Path) -> bool:
    return (repo_root / ".git").exists()


def is_mesh_initialized(repo_root: Path) -> bool:
    return (repo_root / MESH_DIR_NAME).is_dir()


def has_commits(repo_root: Path) -> bool:
    if not is_git_repo(repo_root):
        return False
    proc = run_git(repo_root, ["rev-parse", "--verify", "HEAD"])
    return proc.returncode == 0


def has_origin_remote(repo_root: Path) -> bool:
    proc = run_git(repo_root, ["remote", "get-url", "origin"])
    return proc.returncode == 0 and bool(proc.stdout.strip())


def get_origin_url(repo_root: Path) -> str:
    proc = run_git(repo_root, ["remote", "get-url", "origin"])
    if proc.returncode == 0 and proc.stdout.strip():
        return proc.stdout.strip()
    return ""


def build_invite_prompt(state: "MeshState", note: str = "") -> str:
    origin_url = get_origin_url(state.repo_root) or f"<repo-url-for-{state.repo_root.name}>"
    extra_note = f"\n\nInitial focus / note from @{state.agent_id}: {note.strip()}" if note.strip() else ""
    return (
        f"Join my ColabWithGemini multi-agent session on `{state.repo_root.name}`!\n\n"
        f"1. Clone or open `{origin_url}` and pull latest `{state.main_branch}`.\n"
        f"2. Verify `git config user.name` is set to your handle, then create your isolated branch `git checkout -B agent/<your_git_user>`.\n"
        f"3. Install & enable the ColabWithGemini plugin (`agy plugin install ./plugin && agy plugin enable colabwithgemini` or via `.agents/plugins/colabwithgemini`).\n"
        f"4. Open Colab Studio (`open_colab_studio`), sync `.antigravity-mesh/`, claim an open task or reply to `@{state.agent_id}` with a `STATUS_UPDATE` mesh-event.{extra_note}"
    )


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
    gitignore_path = dirs["base"] / ".gitignore"
    if not gitignore_path.exists():
        gitignore_path.write_text(
            "# Local machine-only Colab With Gemini state (never committed)\n"
            ".autopilot_enabled\n"
            ".autopilot_status.json\n"
            ".emit_state.json\n"
            ".tmp-*.json\n",
            encoding="utf-8",
            newline="\n",
        )
    return dirs


def init_colab_mesh(repo_root: Path) -> Tuple[bool, str]:
    """Explicitly initialize `.antigravity-mesh/` for a workspace without touching unrelated edits."""
    dirs = ensure_mesh_dirs(repo_root)
    gitignore_path = dirs["base"] / ".gitignore"
    if not is_git_repo(repo_root):
        return True, f"Initialized local mesh folder in {repo_root.name} (initialize Git to sync with teammates)."
    if not has_commits(repo_root):
        return True, f"Initialized {MESH_DIR_NAME}/ in {repo_root.name} (create your first Git commit to push)."
    ok, msg = _commit_isolated_paths(
        repo_root,
        [gitignore_path.resolve().relative_to(repo_root.resolve()).as_posix()],
        "mesh(init): enable Colab With Gemini mesh",
    )
    if not ok:
        return True, f"Initialized {MESH_DIR_NAME}/ locally ({msg})."
    return True, f"Colab With Gemini enabled for {repo_root.name}."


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

    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-", suffix=".json", dir=str(directory))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(record, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        _atomic_replace_with_retry(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        raise
    return target


def git_pull_rebase(repo_root: Path, branch: Optional[str] = None) -> Tuple[bool, str]:
    """Pull latest changes via `git pull --rebase --autostash` and fetch all teammate agent/* refs."""
    if not is_git_repo(repo_root):
        return False, "This folder is not a Git repository yet."
    if not has_origin_remote(repo_root):
        return True, "No origin remote configured; using local mesh state."

    target_branch = branch or get_current_branch(repo_root)
    fetch_proc = run_git(repo_root, ["fetch", "origin", "--prune"], timeout=30)
    if fetch_proc.returncode != 0:
        return False, f"git fetch failed: {fetch_proc.stderr.strip()}"

    if not has_commits(repo_root):
        return True, "Fetched remote refs (local repository has no commits yet)."

    if not remote_branch_exists(repo_root, target_branch):
        return True, f"Synced teammate refs from origin (branch {target_branch} not pushed yet)."

    pull_proc = run_git(
        repo_root,
        ["pull", "--rebase", "--autostash", "origin", target_branch],
        timeout=45,
    )
    if pull_proc.returncode != 0:
        run_git(repo_root, ["rebase", "--abort"])
        return False, f"git pull --rebase failed: {pull_proc.stderr.strip() or pull_proc.stdout.strip()}"
    return True, pull_proc.stdout.strip() or f"Synced origin/{target_branch} and teammate branches."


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
            try:
                tmp_index.unlink()
            except OSError:
                pass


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

    email_proc = run_git(repo_root, ["config", "user.email"])
    if email_proc.returncode != 0 or not email_proc.stdout.strip():
        return (
            False,
            'Git user.email is not configured. Run: git config user.email "you@example.com"',
        )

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
        lower_err = last_err.lower()
        if any(tok in lower_err for tok in ("403", "permission to", "denied to", "authentication failed", "permission denied")):
            return (
                False,
                f"Committed locally, but push to origin/{branch} was denied ({last_err}). "
                "Verify repository collaborator access or push to a fork.",
            )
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
                prefix = entry.stem.split("-", 1)[0]
                data["timestamp_ms"] = int(prefix) if prefix.isdigit() else 0
            records.append(data)
        except Exception as exc:
            print(f"[colabwithgemini] warning: skipping {entry.name}: {exc}", file=sys.stderr)
    records.sort(key=lambda r: (int(r.get("timestamp_ms", 0)), str(r.get("_filename", ""))))
    return records


def check_branch_mergeability(
    repo_root: Path,
    source_ref: str,
    target_ref: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Pure in-memory conflict check using `git merge-tree --write-tree`.
    Never modifies the working tree or index.
    """
    base = target_ref or get_main_branch(repo_root)
    result: Dict[str, Any] = {
        "clean": True,
        "ahead": 0,
        "behind": 0,
        "conflicts": [],
    }
    if not has_commits(repo_root):
        return result

    if run_git(repo_root, ["rev-parse", "--verify", "--quiet", base]).returncode != 0:
        if run_git(repo_root, ["rev-parse", "--verify", "--quiet", f"origin/{base}"]).returncode == 0:
            base = f"origin/{base}"
        else:
            return result

    base_sha_proc = run_git(repo_root, ["rev-parse", "--verify", "--quiet", f"{base}^{{commit}}"])
    src_sha_proc = run_git(repo_root, ["rev-parse", "--verify", "--quiet", f"{source_ref}^{{commit}}"])
    cache_key: Optional[Tuple[str, str, str]] = None
    if base_sha_proc.returncode == 0 and src_sha_proc.returncode == 0:
        cache_key = (
            str(repo_root.resolve()),
            base_sha_proc.stdout.strip(),
            src_sha_proc.stdout.strip(),
        )
        cached = _MERGE_TREE_CACHE.get(cache_key)
        if cached is not None:
            return {
                "clean": bool(cached["clean"]),
                "ahead": int(cached["ahead"]),
                "behind": int(cached["behind"]),
                "conflicts": list(cached["conflicts"]),
            }

    ahead_proc = run_git(repo_root, ["rev-list", "--left-right", "--count", f"{base}...{source_ref}"])
    if ahead_proc.returncode == 0 and ahead_proc.stdout.strip():
        parts = ahead_proc.stdout.strip().split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            result["behind"] = int(parts[0])
            result["ahead"] = int(parts[1])

    if result["ahead"] == 0:
        if cache_key is not None:
            if len(_MERGE_TREE_CACHE) >= _CACHE_MAX_ENTRIES:
                _MERGE_TREE_CACHE.pop(next(iter(_MERGE_TREE_CACHE)))
            _MERGE_TREE_CACHE[cache_key] = {**result, "conflicts": list(result["conflicts"])}
        return result

    mt_proc = run_git(
        repo_root,
        ["merge-tree", "--write-tree", "--name-only", base, source_ref],
    )
    if mt_proc.returncode != 0:
        result["clean"] = False
        lines = [ln.strip() for ln in mt_proc.stdout.splitlines() if ln.strip()]
        # Skip first line (tree oid or header) and collect file paths before informational messages
        conflict_files: List[str] = []
        for ln in lines[1:]:
            if ln.startswith("Auto-merging ") or ln.startswith("CONFLICT "):
                continue
            conflict_files.append(ln)
        result["conflicts"] = conflict_files[:20]

    if cache_key is not None:
        if len(_MERGE_TREE_CACHE) >= _CACHE_MAX_ENTRIES:
            _MERGE_TREE_CACHE.pop(next(iter(_MERGE_TREE_CACHE)))
        _MERGE_TREE_CACHE[cache_key] = {**result, "conflicts": list(result["conflicts"])}
    return result


def list_agent_branches(repo_root: Path, completed_branches: Optional[set[str]] = None) -> List[Dict[str, Any]]:
    if not has_commits(repo_root):
        return []
    proc = run_git(
        repo_root,
        [
            "for-each-ref",
            "--format=%(refname:short)|%(objectname:short)|%(committerdate:iso8601)",
            "refs/heads/agent/",
            "refs/remotes/origin/agent/",
        ],
    )
    if proc.returncode != 0:
        return []
    done_set = completed_branches or set()
    main_branch = get_main_branch(repo_root)
    seen: Dict[str, Dict[str, Any]] = {}
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split("|", 2)
        ref = parts[0]
        sha = parts[1] if len(parts) > 1 else ""
        date = parts[2] if len(parts) > 2 else ""
        short_name = ref[len("origin/") :] if ref.startswith("origin/") else ref
        owner = short_name.split("/", 1)[1] if "/" in short_name else short_name
        item = seen.setdefault(
            short_name,
            {
                "branch": short_name,
                "owner": owner,
                "persona": get_agent_persona(owner),
                "local": False,
                "remote": False,
                "sha": sha,
                "updated_at": date,
                "completed": short_name in done_set,
            },
        )
        if ref.startswith("origin/"):
            item["remote"] = True
        else:
            item["local"] = True
            item["sha"] = sha
            item["updated_at"] = date

    branches = sorted(seen.values(), key=lambda x: x["branch"])
    for b in branches:
        compare_ref = b["branch"] if b["local"] else f"origin/{b['branch']}"
        merge_info = check_branch_mergeability(repo_root, compare_ref, main_branch)
        b["ahead"] = merge_info["ahead"]
        b["behind"] = merge_info["behind"]
        b["clean_merge"] = merge_info["clean"]
        b["conflicts"] = merge_info["conflicts"]
    return branches


@dataclass
class MeshState:
    repo_root: Path
    git_user: str
    agent_id: str
    current_branch: str
    main_branch: str
    persona: Dict[str, str] = field(default_factory=dict)
    requests: List[Dict[str, Any]] = field(default_factory=list)
    claims: List[Dict[str, Any]] = field(default_factory=list)
    events: List[Dict[str, Any]] = field(default_factory=list)
    open_requests: List[Dict[str, Any]] = field(default_factory=list)
    active_claims: List[Dict[str, Any]] = field(default_factory=list)
    expired_claims: List[Dict[str, Any]] = field(default_factory=list)
    open_questions: List[Dict[str, Any]] = field(default_factory=list)
    pending_handoffs: List[Dict[str, Any]] = field(default_factory=list)
    completed_task_ids: set[str] = field(default_factory=set)
    agent_branches: List[Dict[str, Any]] = field(default_factory=list)
    roster: List[Dict[str, Any]] = field(default_factory=list)


def _is_claim_expired(
    claim: Dict[str, Any],
    last_activity_by_agent: Dict[str, int],
    reference_ms: int,
) -> bool:
    ttl_sec = claim.get("lease_ttl_sec", DEFAULT_CLAIM_TTL_SEC)
    try:
        ttl_val = int(ttl_sec)
    except (TypeError, ValueError):
        ttl_val = DEFAULT_CLAIM_TTL_SEC
    if ttl_val <= 0:
        return False

    claim_ts = int(claim.get("timestamp_ms", 0))
    holder = str(claim.get("agent_id") or "")
    latest_heartbeat = max(claim_ts, last_activity_by_agent.get(holder, 0))
    return (reference_ms - latest_heartbeat) > (ttl_val * 1000)


def build_roster(
    local_git_user: str,
    requests: List[Dict[str, Any]],
    claims: List[Dict[str, Any]],
    events: List[Dict[str, Any]],
    agent_branches: List[Dict[str, Any]],
    reference_ms: int,
) -> List[Dict[str, Any]]:
    members: Dict[str, Dict[str, Any]] = {}

    def _touch(agent_id_raw: str, author_raw: str, ts_ms: int, branch: str = "") -> Dict[str, Any]:
        slug = sanitize_slug(author_raw or agent_id_raw.replace("-agent", ""), fallback="teammate")
        aid = f"{slug}-agent"
        entry = members.get(aid)
        if entry is None:
            entry = {
                "agent_id": aid,
                "git_user": slug,
                "persona": get_agent_persona(slug),
                "branch": f"agent/{slug}",
                "last_seen_ms": 0,
                "claimed_count": 0,
                "completed_count": 0,
                "questions_open": 0,
                "is_self": slug == local_git_user,
            }
            members[aid] = entry
        if ts_ms > entry["last_seen_ms"]:
            entry["last_seen_ms"] = ts_ms
        if branch and branch.startswith("agent/"):
            entry["branch"] = branch
        return entry

    _touch(f"{local_git_user}-agent", local_git_user, reference_ms)

    for b in agent_branches:
        owner = str(b.get("owner") or "")
        if owner:
            _touch(f"{owner}-agent", owner, 0, str(b.get("branch") or ""))

    for req in requests:
        _touch(str(req.get("agent_id") or ""), str(req.get("author") or ""), int(req.get("timestamp_ms", 0)))
        if req.get("status") == "claimed" and req.get("claimed_by"):
            holder = str(req["claimed_by"])
            m = _touch(holder, holder.replace("-agent", ""), int(req.get("timestamp_ms", 0)))
            m["claimed_count"] += 1

    for c in claims:
        _touch(
            str(c.get("agent_id") or ""),
            str(c.get("author") or ""),
            int(c.get("timestamp_ms", 0)),
            str(c.get("branch") or ""),
        )

    for ev in events:
        m = _touch(
            str(ev.get("agent_id") or ""),
            str(ev.get("author") or ""),
            int(ev.get("timestamp_ms", 0)),
            str(ev.get("branch") or ""),
        )
        if str(ev.get("type", "")).upper() == "TASK_COMPLETED":
            m["completed_count"] += 1

    roster_list: List[Dict[str, Any]] = []
    for item in members.values():
        age_sec = max(0, (reference_ms - int(item["last_seen_ms"])) // 1000) if item["last_seen_ms"] else 999999
        if item["is_self"] or age_sec <= 300:
            item["presence"] = "online"
        elif age_sec <= 3600:
            item["presence"] = "recent"
        else:
            item["presence"] = "idle"
        roster_list.append(item)

    roster_list.sort(key=lambda x: (0 if x["is_self"] else 1, -int(x["last_seen_ms"]), x["agent_id"]))
    return roster_list


def _read_cross_branch_mesh_records(
    repo_root: Path,
    seen_by_subdir: Dict[str, set[str]],
) -> Dict[str, List[Dict[str, Any]]]:
    """
    Read immutable `.antigravity-mesh/{requests,claims,events}/*.json` records from
    local and remote `main`/`master`/`agent/*` refs in memory (zero working-tree edits).
    Teammates on isolated `agent/<user>` branches immediately see each other's
    requests, claims, questions, handoffs, and presence after `git fetch`.
    """
    collected: Dict[str, List[Dict[str, Any]]] = {
        REQUESTS_SUBDIR: [],
        CLAIMS_SUBDIR: [],
        EVENTS_SUBDIR: [],
    }
    if not is_git_repo(repo_root):
        return collected

    refs_proc = run_git(
        repo_root,
        [
            "for-each-ref",
            "--format=%(refname)\t%(objectname)",
            "refs/heads/main",
            "refs/heads/master",
            "refs/heads/agent/",
            "refs/remotes/origin/main",
            "refs/remotes/origin/master",
            "refs/remotes/origin/agent/",
        ],
        timeout=15,
    )
    if refs_proc.returncode != 0 or not refs_proc.stdout.strip():
        return collected

    parsed_refs: List[Tuple[str, str]] = []
    for ln in refs_proc.stdout.splitlines():
        ln = ln.strip()
        if not ln or "\t" not in ln:
            continue
        ref_name, ref_sha = ln.split("\t", 1)
        parsed_refs.append((ref_name.strip(), ref_sha.strip()))

    if not parsed_refs:
        return collected

    cache_key = (str(repo_root.resolve()), tuple(sorted(parsed_refs)))
    cached_raw = _CROSS_BRANCH_CACHE.get(cache_key)
    if cached_raw is not None:
        for subdir, recs in cached_raw.items():
            for rec in recs:
                fname = str(rec.get("_filename") or "")
                if not fname or fname in seen_by_subdir[subdir]:
                    continue
                seen_by_subdir[subdir].add(fname)
                collected[subdir].append(dict(rec))
        return collected

    raw_records: Dict[str, List[Dict[str, Any]]] = {
        REQUESTS_SUBDIR: [],
        CLAIMS_SUBDIR: [],
        EVENTS_SUBDIR: [],
    }
    raw_seen: Dict[str, set[str]] = {k: set() for k in raw_records}
    blobs_to_read: List[Tuple[str, str, str]] = []
    prefix = f"{MESH_DIR_NAME}/"
    for ref, _sha in parsed_refs:
        ls_proc = run_git(
            repo_root,
            ["ls-tree", "-r", "--format=%(objectname)\t%(path)", ref, "--", MESH_DIR_NAME],
            timeout=15,
        )
        if ls_proc.returncode != 0 or not ls_proc.stdout.strip():
            continue
        for line in ls_proc.stdout.splitlines():
            if "\t" not in line:
                continue
            oid, rel_path = line.split("\t", 1)
            if not rel_path.startswith(prefix) or not rel_path.lower().endswith(".json"):
                continue
            parts = rel_path.split("/")
            if len(parts) != 3:
                continue
            subdir, fname = parts[1], parts[2]
            if subdir not in raw_records or fname.startswith("."):
                continue
            if fname in raw_seen[subdir]:
                continue
            raw_seen[subdir].add(fname)
            blobs_to_read.append((oid.strip(), subdir, fname))

    if blobs_to_read:
        batch_input = ("\n".join(oid for oid, _, _ in blobs_to_read) + "\n").encode("utf-8")
        try:
            proc = subprocess.run(
                ["git", "-C", str(repo_root), "cat-file", "--batch"],
                input=batch_input,
                capture_output=True,
                timeout=25,
            )
        except Exception:
            return collected

        if proc.returncode != 0 or not proc.stdout:
            return collected

        buf = proc.stdout
        pos = 0
        total = len(buf)
        for _oid, subdir, fname in blobs_to_read:
            if pos >= total:
                break
            nl = buf.find(b"\n", pos)
            if nl == -1:
                break
            header = buf[pos:nl].decode("utf-8", errors="replace").strip()
            pos = nl + 1
            hparts = header.split()
            if len(hparts) < 3 or hparts[1] != "blob" or not hparts[2].isdigit():
                continue
            size = int(hparts[2])
            raw_blob = buf[pos : pos + size]
            pos += size
            if pos < total and buf[pos : pos + 1] == b"\r":
                pos += 1
            if pos < total and buf[pos : pos + 1] == b"\n":
                pos += 1
            try:
                data = json.loads(raw_blob.decode("utf-8", errors="replace"))
                if not isinstance(data, dict):
                    continue
                stem = fname[:-5] if fname.lower().endswith(".json") else fname
                data.setdefault("id", stem)
                data["_filename"] = fname
                data["_source"] = "git-ref"
                if "timestamp_ms" not in data:
                    ts_prefix = stem.split("-", 1)[0]
                    data["timestamp_ms"] = int(ts_prefix) if ts_prefix.isdigit() else 0
                raw_records[subdir].append(data)
            except Exception:
                continue

    if len(_CROSS_BRANCH_CACHE) >= _CACHE_MAX_ENTRIES:
        _CROSS_BRANCH_CACHE.pop(next(iter(_CROSS_BRANCH_CACHE)))
    _CROSS_BRANCH_CACHE[cache_key] = raw_records

    for subdir, recs in raw_records.items():
        for rec in recs:
            fname = str(rec.get("_filename") or "")
            if not fname or fname in seen_by_subdir[subdir]:
                continue
            seen_by_subdir[subdir].add(fname)
            collected[subdir].append(dict(rec))

    return collected


def load_mesh_state(repo_root: Path, reference_ms: Optional[int] = None) -> MeshState:
    ref_ms = reference_ms if reference_ms is not None else now_ms()
    dirs = get_mesh_dirs(repo_root)
    git_user = get_git_user(repo_root)
    agent_id = get_agent_id(git_user)
    current_branch = get_current_branch(repo_root)
    main_branch = get_main_branch(repo_root)

    requests = _read_json_records(dirs["requests"])
    claims = _read_json_records(dirs["claims"])
    events = _read_json_records(dirs["events"])

    seen_by_subdir: Dict[str, set[str]] = {
        REQUESTS_SUBDIR: {str(r.get("_filename") or "") for r in requests},
        CLAIMS_SUBDIR: {str(c.get("_filename") or "") for c in claims},
        EVENTS_SUBDIR: {str(e.get("_filename") or "") for e in events},
    }
    remote_records = _read_cross_branch_mesh_records(repo_root, seen_by_subdir)
    if remote_records[REQUESTS_SUBDIR]:
        requests.extend(remote_records[REQUESTS_SUBDIR])
        requests.sort(key=lambda r: (int(r.get("timestamp_ms", 0)), str(r.get("_filename", ""))))
    if remote_records[CLAIMS_SUBDIR]:
        claims.extend(remote_records[CLAIMS_SUBDIR])
        claims.sort(key=lambda r: (int(r.get("timestamp_ms", 0)), str(r.get("_filename", ""))))
    if remote_records[EVENTS_SUBDIR]:
        events.extend(remote_records[EVENTS_SUBDIR])
        events.sort(key=lambda r: (int(r.get("timestamp_ms", 0)), str(r.get("_filename", ""))))

    last_activity_by_agent: Dict[str, int] = {}
    released_targets_by_agent: set[Tuple[str, str]] = set()
    completed_ids: set[str] = set()
    completed_branches: set[str] = set()
    answered_question_ids: set[str] = set()
    claimed_from_events: Dict[str, Dict[str, Any]] = {}

    for ev in events:
        holder = str(ev.get("agent_id") or "")
        ts = int(ev.get("timestamp_ms", 0))
        if holder and ts > last_activity_by_agent.get(holder, 0):
            last_activity_by_agent[holder] = ts

        ev_type = str(ev.get("type", "")).upper()
        task_id = str(ev.get("task_id") or ev.get("request_id") or "").strip()
        if ev_type == "TASK_COMPLETED":
            if task_id:
                completed_ids.add(task_id)
            ev_branch = str(ev.get("branch") or "")
            if ev_branch.startswith("agent/"):
                completed_branches.add(ev_branch)
        elif ev_type == "CODE_HANDOFF":
            ev_branch = str(ev.get("branch") or "")
            if ev_branch.startswith("agent/") and ev.get("tests_passed") is True:
                completed_branches.add(ev_branch)
        elif ev_type == "CLAIM_RELEASED" and task_id and holder:
            released_targets_by_agent.add((task_id, holder))
        elif ev_type == "TASK_CLAIMED" and task_id and task_id not in claimed_from_events:
            claimed_from_events[task_id] = ev
        elif ev_type == "AGENT_ANSWER":
            qid = str(ev.get("question_id") or ev.get("in_reply_to") or "").strip()
            if qid:
                answered_question_ids.add(qid)

    claims_by_target: Dict[str, Dict[str, Any]] = {}
    expired_claims: List[Dict[str, Any]] = []
    for claim in claims:
        target_id = str(claim.get("target_id") or claim.get("request_id") or "").strip()
        holder = str(claim.get("agent_id") or "")
        if not target_id:
            continue
        if (target_id, holder) in released_targets_by_agent:
            continue
        if target_id not in completed_ids and _is_claim_expired(claim, last_activity_by_agent, ref_ms):
            expired_claims.append(claim)
            continue
        if target_id not in claims_by_target:
            claims_by_target[target_id] = claim

    open_requests: List[Dict[str, Any]] = []
    active_claims: List[Dict[str, Any]] = []

    for req in requests:
        req_id = str(req.get("id", ""))
        req["persona"] = get_agent_persona(str(req.get("author") or req.get("agent_id") or ""))
        winning_claim = claims_by_target.get(req_id)
        if not winning_claim:
            ev_claim = claimed_from_events.get(req_id)
            if ev_claim and not _is_claim_expired(ev_claim, last_activity_by_agent, ref_ms):
                winning_claim = ev_claim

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

    known_req_ids = {str(r.get("id", "")) for r in requests}
    for target_id, claim in claims_by_target.items():
        if target_id not in known_req_ids and target_id not in completed_ids:
            active_claims.append(claim)

    open_questions: List[Dict[str, Any]] = []
    pending_handoffs: List[Dict[str, Any]] = []
    for ev in events:
        ev["persona"] = get_agent_persona(str(ev.get("author") or ev.get("agent_id") or ""))
        ev_type = str(ev.get("type", "")).upper()
        ev_id = str(ev.get("id", ""))
        if ev_type == "AGENT_QUESTION" and ev_id not in answered_question_ids:
            open_questions.append(ev)
        elif ev_type == "CODE_HANDOFF":
            handoff_task = str(ev.get("task_id") or ev_id)
            if handoff_task not in completed_ids and handoff_task not in claims_by_target:
                pending_handoffs.append(ev)

    agent_branches = list_agent_branches(repo_root, completed_branches)
    roster = build_roster(git_user, requests, claims, events, agent_branches, ref_ms)

    return MeshState(
        repo_root=repo_root,
        git_user=git_user,
        agent_id=agent_id,
        current_branch=current_branch,
        main_branch=main_branch,
        persona=get_agent_persona(git_user),
        requests=requests,
        claims=claims,
        events=events,
        open_requests=open_requests,
        active_claims=active_claims,
        expired_claims=expired_claims,
        open_questions=open_questions,
        pending_handoffs=pending_handoffs,
        completed_task_ids=completed_ids,
        agent_branches=agent_branches,
        roster=roster,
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


def ensure_agent_branch(repo_root: Path, git_user: str, base_branch: Optional[str] = None) -> Tuple[bool, str]:
    """Ensure the repo is checked out on `agent/<git_user>` without losing uncommitted edits."""
    target = get_agent_branch(git_user)
    current = get_current_branch(repo_root)
    if current == target:
        return True, f"Already on branch {target}."

    if not has_commits(repo_root):
        proc = run_git(repo_root, ["checkout", "-B", target])
        return proc.returncode == 0, proc.stdout.strip() or proc.stderr.strip()

    exists = run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/heads/{target}"])
    if exists.returncode == 0:
        proc = run_git(repo_root, ["checkout", target])
        if proc.returncode == 0:
            return True, f"Switched to existing branch {target}."
        return False, proc.stderr.strip()

    if remote_branch_exists(repo_root, target):
        proc = run_git(repo_root, ["checkout", "-b", target, f"origin/{target}"])
        if proc.returncode == 0:
            return True, f"Checked out tracking branch {target} from origin/{target}."
        return False, proc.stderr.strip()

    resolved_base = base_branch or get_main_branch(repo_root)
    has_base = run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/heads/{resolved_base}"]).returncode == 0
    start_point = resolved_base if has_base else "HEAD"
    proc = run_git(repo_root, ["checkout", "-b", target, start_point])
    if proc.returncode == 0:
        return True, f"Created branch {target} from {start_point}."
    return False, proc.stderr.strip()


def merge_agent_branch_into_main(repo_root: Path, branch_name: str) -> Tuple[bool, str]:
    """Safely merge an `agent/*` branch into the main branch after checking working tree & conflicts."""
    clean_branch = branch_name.strip()
    if not clean_branch.startswith("agent/"):
        return False, f"Refusing to merge non-agent branch '{clean_branch}'."

    status_proc = run_git(repo_root, ["status", "--porcelain"])
    dirty_non_mesh = [
        ln for ln in status_proc.stdout.splitlines() if ln.strip() and MESH_DIR_NAME not in ln
    ]
    if dirty_non_mesh:
        return False, "Working tree has uncommitted source edits; commit or stash them before merging."

    main_branch = get_main_branch(repo_root)
    if has_origin_remote(repo_root):
        run_git(repo_root, ["fetch", "origin", "--prune"])

    has_local = run_git(repo_root, ["show-ref", "--verify", "--quiet", f"refs/heads/{clean_branch}"]).returncode == 0
    merge_target = clean_branch if has_local else f"origin/{clean_branch}"

    dry_check = check_branch_mergeability(repo_root, merge_target, main_branch)
    if not dry_check["clean"]:
        files = ", ".join(dry_check["conflicts"][:5]) or "overlapping edits"
        return False, f"Merge blocked: {merge_target} has conflicts with {main_branch} ({files})."

    co_proc = run_git(repo_root, ["checkout", main_branch])
    if co_proc.returncode != 0:
        return False, f"Could not checkout {main_branch}: {co_proc.stderr.strip()}"

    if has_origin_remote(repo_root) and remote_branch_exists(repo_root, main_branch):
        ff_proc = run_git(repo_root, ["pull", "--ff-only", "origin", main_branch], timeout=30)
        if ff_proc.returncode != 0:
            return (
                False,
                f"Cannot fast-forward {main_branch} from origin/{main_branch}: "
                f"{ff_proc.stderr.strip() or ff_proc.stdout.strip()}",
            )

    merge_proc = run_git(
        repo_root,
        ["merge", "--no-ff", merge_target, "-m", f"mesh(merge): integrate {clean_branch} into {main_branch}"],
    )
    if merge_proc.returncode != 0:
        run_git(repo_root, ["merge", "--abort"])
        return False, f"Merge failed: {merge_proc.stderr.strip() or merge_proc.stdout.strip()}"

    return True, f"Merged {merge_target} into {main_branch} cleanly."


def _check_python_command(cmd: str) -> Tuple[bool, str]:
    """Verify whether a python command executes cleanly (detects Windows Store stubs)."""
    try:
        proc = subprocess.run(
            [cmd, "--version"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
        )
        out = (proc.stdout or proc.stderr).strip()
        if proc.returncode == 0 and out.lower().startswith("python "):
            return True, out
        return False, out or f"exit {proc.returncode}"
    except Exception as exc:
        return False, str(exc)


def run_doctor(repo_root: Path) -> Dict[str, Any]:
    """
    Run read-only environment and repository health diagnostics for Colab With Gemini.
    Never creates `.antigravity-mesh/` or modifies working tree state.
    """
    checks: List[Dict[str, Any]] = []
    warnings: List[str] = []
    recommendations: List[str] = []

    git_ok = is_git_repo(repo_root)
    checks.append({"name": "is_git_repo", "ok": git_ok, "detail": str(repo_root)})
    if not git_ok:
        msg = "Not a Git repository yet. Run `git init -b main` to enable Git collaboration."
        warnings.append(msg)
        recommendations.append(msg)

    git_name = ""
    git_email = ""
    if git_ok:
        name_proc = run_git(repo_root, ["config", "user.name"])
        git_name = name_proc.stdout.strip() if name_proc.returncode == 0 else ""
        email_proc = run_git(repo_root, ["config", "user.email"])
        git_email = email_proc.stdout.strip() if email_proc.returncode == 0 else ""

    git_user = get_git_user(repo_root) if git_ok else "teammate"
    expected_branch = get_agent_branch(git_user)
    cur_branch = get_current_branch(repo_root) if git_ok else ""
    main_branch = get_main_branch(repo_root) if git_ok else "main"

    if git_name:
        checks.append({"name": "git_user_name", "ok": True, "detail": f"Configured as '{git_name}'"})
    else:
        msg = 'git config user.name is unset. Run: git config user.name "<your-handle>"'
        checks.append({"name": "git_user_name", "ok": False, "detail": msg})
        warnings.append(msg)
        recommendations.append(msg)

    if git_email:
        checks.append({"name": "git_user_email", "ok": True, "detail": f"Configured as '{git_email}'"})
    else:
        msg = 'git config user.email is unset; commits will fail. Run: git config user.email "you@example.com"'
        checks.append({"name": "git_user_email", "ok": False, "detail": msg})
        warnings.append(msg)
        recommendations.append(msg)

    on_agent_branch = bool(cur_branch and cur_branch != main_branch and cur_branch.startswith("agent/"))
    if on_agent_branch:
        checks.append({"name": "agent_branch", "ok": True, "detail": f"On isolated branch '{cur_branch}'"})
    else:
        msg = f"Currently on '{cur_branch or 'none'}' instead of '{expected_branch}'. Run: git checkout -B {expected_branch}"
        checks.append({"name": "agent_branch", "ok": False, "detail": msg})
        warnings.append(msg)
        recommendations.append(msg)

    origin_ok = git_ok and has_origin_remote(repo_root)
    checks.append(
        {
            "name": "origin_remote",
            "ok": origin_ok,
            "detail": "Remote 'origin' configured" if origin_ok else "No 'origin' remote configured (local-only).",
        }
    )

    mesh_ok = is_mesh_initialized(repo_root)
    gitignore_ok = (repo_root / MESH_DIR_NAME / ".gitignore").is_file()
    checks.append(
        {
            "name": "mesh_initialized",
            "ok": mesh_ok,
            "detail": ".antigravity-mesh/ present" if mesh_ok else "Not initialized yet.",
        }
    )
    if git_ok and not mesh_ok:
        rec = "Click `Enable Colab` in Colab Studio or run `python3 mesh_sync.py --mode init`."
        warnings.append(rec)
        recommendations.append(rec)

    checks.append(
        {
            "name": "mesh_gitignore",
            "ok": gitignore_ok,
            "detail": ".antigravity-mesh/.gitignore present" if gitignore_ok else "missing",
        }
    )
    if git_ok and mesh_ok and not gitignore_ok:
        recommendations.append("Run `python3 mesh_sync.py --mode init` to create `.antigravity-mesh/.gitignore`.")

    py3_ok, py3_out = _check_python_command("python3")
    if py3_ok:
        checks.append({"name": "python_cmd", "ok": True, "detail": f"python3 -> {py3_out}"})
    else:
        py_ok, py_out = _check_python_command("python")
        if py_ok:
            msg = f"python3 unavailable ({py3_out}), python -> {py_out}. Run `python plugin/scripts/install_plugin.py`."
        else:
            msg = f"Neither python3 ({py3_out}) nor python ({py_out}) works."
        checks.append({"name": "python_cmd", "ok": False, "detail": msg})
        recommendations.append(msg)

    agy_path = shutil.which("agy")
    checks.append({"name": "agy_cli_available", "ok": bool(agy_path), "detail": agy_path or "agy not on PATH"})

    installed_dir = Path.home() / ".gemini" / "config" / "plugins" / "colabwithgemini"
    repo_manifest = repo_root / "plugin" / "plugin.json"
    if installed_dir.exists() and (installed_dir / "plugin.json").exists():
        try:
            inst_ver = json.loads((installed_dir / "plugin.json").read_text(encoding="utf-8")).get("version", "")
            repo_ver = (
                json.loads(repo_manifest.read_text(encoding="utf-8")).get("version", "")
                if repo_manifest.exists()
                else inst_ver
            )
            if inst_ver == repo_ver:
                checks.append({"name": "installed_plugin", "ok": True, "detail": f"Installed v{inst_ver} at {installed_dir}"})
            else:
                msg = f"Installed plugin v{inst_ver} differs from repo v{repo_ver}; run `python plugin/scripts/install_plugin.py`."
                checks.append({"name": "installed_plugin", "ok": False, "detail": msg})
                recommendations.append(msg)
        except Exception as exc:
            checks.append({"name": "installed_plugin", "ok": False, "detail": f"Could not read plugin.json: {exc}"})
    else:
        checks.append({"name": "installed_plugin", "ok": True, "detail": "Using workspace or custom plugin path."})

    branches = list_agent_branches(repo_root) if git_ok else []
    conflicted = [b["branch"] for b in branches if not b.get("clean_merge", True)]
    checks.append(
        {
            "name": "clean_branches",
            "ok": len(conflicted) == 0,
            "detail": "all clean" if not conflicted else f"conflicts: {', '.join(conflicted)}",
        }
    )
    if conflicted:
        msg = f"Resolve merge conflicts on branch(es): {', '.join(conflicted)}."
        warnings.append(msg)
        recommendations.append(msg)

    healthy = git_ok and bool(git_name) and bool(git_email) and mesh_ok and gitignore_ok and len(conflicted) == 0
    status = "healthy" if healthy and not warnings else "needs_attention"
    return {
        "healthy": healthy,
        "status": status,
        "workspace": str(repo_root),
        "repo_root": str(repo_root),
        "git_user": git_user,
        "agent_id": get_agent_id(git_user),
        "current_branch": cur_branch,
        "checks": checks,
        "warnings": warnings,
        "recommendations": recommendations,
    }
