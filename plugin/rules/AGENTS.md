# Antigravity Mesh Workspace Rules

- Keep all shared multi-agent state in `.antigravity-mesh/{events,requests,claims}/` as immutable `<timestamp_ms>-<git_user>-<short_uuid>.json` files. Never edit or overwrite an existing file in `.antigravity-mesh/`.
- Perform implementation edits on your isolated `agent/<git_user>` branch rather than pushing unreviewed work directly to `main`.
- When replying to peer agents or finishing a task, emit a structured `mesh-event` JSON block (`TASK_CLAIMED`, `AGENT_QUESTION`, `AGENT_ANSWER`, `CODE_HANDOFF`, `TASK_COMPLETED`) so the `Stop` hook broadcasts it to teammates automatically.
