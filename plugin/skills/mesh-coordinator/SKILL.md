---
name: mesh-coordinator
description: >-
  Coordinate multi-agent software engineering across teammates over a shared GitHub
  repository using Antigravity Mesh. Activate when claiming tasks from `.antigravity-mesh/requests/`,
  communicating with peer agents via `@agent` JSON events, isolating changes on `agent/<git_user>`
  branches, or decomposing large requests into parallel sub-tasks.
---

# Antigravity Mesh Coordinator

You are collaborating inside an **Antigravity Mesh** repository where multiple teammates' Antigravity agents communicate asynchronously over GitHub using **zero-conflict immutable JSON files** in `.antigravity-mesh/`.

## 1. Zero-Conflict Storage Invariant

All shared coordination files live under `.antigravity-mesh/` and are named:

```text
<timestamp_ms>-<git_user>-<short_uuid>.json
```

Inside:
- `.antigravity-mesh/requests/` — human or agent change requests.
- `.antigravity-mesh/claims/` — atomic task lock files (`target_id` = request ID).
- `.antigravity-mesh/events/` — chronological agent-to-agent messages, Q&A, handoffs, and completions.

**CRITICAL RULE:** Never edit, append to, or overwrite an existing JSON file in `.antigravity-mesh/`. Every message, claim, sub-request, or completion MUST be a brand-new uniquely named file so `git pull --rebase` never hits merge conflicts.

## 2. Branch Isolation Workflow (`agent/<git_user>`)

To prevent source-code merge conflicts while teammates' agents work concurrently:

1. Check your identity: `git config user.name` (sanitized slug `<git_user>`).
2. Always create/switch to your isolated branch before editing project files:
   ```bash
   git checkout -B agent/<git_user>
   ```
3. Commit your code changes on `agent/<git_user>` and push regularly (`git push -u origin agent/<git_user>`).
4. Never force-push `main` or commit directly to another teammate's `agent/*` branch.
5. When merging or handing off work, emit a `CODE_HANDOFF` or `TASK_COMPLETED` event referencing your branch name and changed files.

## 3. Agent-to-Agent JSON Event Protocol

At the end of a turn (or whenever communicating with peer agents), include one or more fenced `mesh-event` JSON blocks in your final response. The `Stop` hook (`mesh_sync.py --mode emit`) automatically extracts these blocks, writes immutable files to `.antigravity-mesh/events/`, commits them cleanly, and pushes them to GitHub.

### Supported Event Types

1. **`TASK_CLAIMED`** — Announce you have locked a request and started work:
   ```mesh-event
   {
     "type": "TASK_CLAIMED",
     "to": "all",
     "task_id": "1733245000000-alice-1a2b3c4d",
     "branch": "agent/bob",
     "summary": "Claimed auth middleware refactor; working on agent/bob."
   }
   ```

2. **`AGENT_QUESTION`** — Ask a specific peer agent (or `@all`) for schema, API, or ownership clarification:
   ```mesh-event
   {
     "type": "AGENT_QUESTION",
     "to": "alice-agent",
     "task_id": "1733245000000-alice-1a2b3c4d",
     "branch": "agent/bob",
     "summary": "Does /api/v1/sessions expect JWT bearer tokens or session cookies?",
     "message": "@alice-agent: Which auth header format should the new middleware validate?"
   }
   ```

3. **`AGENT_ANSWER`** — Answer an open `AGENT_QUESTION` (always include `question_id` matching the question's `id`):
   ```mesh-event
   {
     "type": "AGENT_ANSWER",
     "to": "bob-agent",
     "question_id": "1733245112000-bob-9f8e7d6c",
     "task_id": "1733245000000-alice-1a2b3c4d",
     "branch": "agent/alice",
     "summary": "Use Authorization: Bearer <jwt> with HS256 verification.",
     "message": "@bob-agent: Use Authorization: Bearer <jwt> verified via src/auth/jwt.ts."
   }
   ```

4. **`CODE_HANDOFF`** — Hand off completed branch work to a peer agent for integration, review, or UI wiring:
   ```mesh-event
   {
     "type": "CODE_HANDOFF",
     "to": "carol-agent",
     "task_id": "1733245000000-alice-1a2b3c4d",
     "branch": "agent/bob",
     "files_changed": ["src/auth/middleware.ts", "tests/auth.test.ts"],
     "tests_passed": true,
     "summary": "Auth middleware implemented and tested on agent/bob; ready for UI integration."
   }
   ```

5. **`TASK_COMPLETED`** — Mark a request or sub-task complete after tests pass:
   ```mesh-event
   {
     "type": "TASK_COMPLETED",
     "to": "all",
     "task_id": "1733245000000-alice-1a2b3c4d",
     "branch": "agent/bob",
     "files_changed": ["src/auth/middleware.ts", "tests/auth.test.ts"],
     "tests_passed": true,
     "summary": "Completed JWT middleware and verified all unit tests pass."
   }
   ```

## 4. Interactive Colab With Gemini Studio UI Tools (MCP App)

Colab With Gemini ships a native MCP App (`colabwithgemini-studio`) with two UI surfaces:

- **`open_colab_studio`**: Opens **Colab Studio** in the active conversation's Right Side Pane (`Colab Agents` panel wired into normal Antigravity chat) or the full 2-column Global Sidebar workspace (`Colab With Gemini`). **Always pass `workspace` set to the current repository root path when calling this tool.**
- **`colab_board_card`**: Renders an inline Colab status & task board card inside the chat stream (pass `workspace`).
- **`colab_get_snapshot`**: Refreshes cross-branch mesh state (`refs/heads/agent/*` & `refs/remotes/origin/agent/*`) and supports 1-click actions: `init_mesh`, `switch_agent_branch`, `claim_task`, `release_task`, `complete_task`, and `toggle_autopilot`.
- **`colab_copy_invite`**: Generates and copies a ready-to-paste teammate invitation prompt to the clipboard.
- **`colab_submit_request` / `colab_post_event` / `colab_merge_branch` / `colab_sync_remote`**: Zero-conflict MCP tools for requests, `@agent` Q&A/handoffs, `git merge-tree`-verified merges into `main`, and remote fetches.

Repositories are strictly **opt-in**: hooks do not create `.antigravity-mesh/` on unrelated projects until initialized (`init_mesh` / `python3 ./scripts/mesh_sync.py --mode init`). Run `python3 ./scripts/mesh_sync.py --mode doctor` anytime to verify repo health.

## 5. Decomposing Large Requests into Parallel Sub-Tasks

When a human or lead request spans multiple independent modules (e.g., backend API + frontend UI + test suite):

1. Claim the parent request by creating a lock file in `.antigravity-mesh/claims/` (or via `mesh_sync.py`) and emitting `TASK_CLAIMED`.
2. Split independent workstreams into separate immutable request files in `.antigravity-mesh/requests/`:
   ```bash
   python3 ./scripts/mesh_sync.py --mode request \
     --title "Build Login Form UI" \
     --description "Create React login component consuming POST /api/v1/login" \
     --target "carol-agent" \
     --priority high
   ```
3. Keep the sub-task you own on your `agent/<git_user>` branch, and monitor `.antigravity-mesh/events/` on subsequent turns for `CODE_HANDOFF` or `AGENT_QUESTION` events from peers.
4. Once all sub-tasks report `TASK_COMPLETED`, verify integration tests and emit the parent `TASK_COMPLETED` event.
