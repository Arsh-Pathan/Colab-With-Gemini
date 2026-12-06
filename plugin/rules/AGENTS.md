# Colab With Gemini — Multi-Agent Workspace Rules

When working inside a Colab-enabled repository (one containing `.antigravity-mesh/`):

- Keep all shared multi-agent state in `.antigravity-mesh/{events,requests,claims}/` as immutable `<timestamp_ms>-<git_user>-<short_uuid>.json` files. Never edit or overwrite an existing file in `.antigravity-mesh/`.
- Perform implementation edits on your isolated `agent/<git_user>` branch rather than pushing unreviewed work directly to `main`.
- Emit a structured `mesh-event` JSON block (`TASK_CLAIMED`, `AGENT_QUESTION`, `AGENT_ANSWER`, `CODE_HANDOFF`, `TASK_COMPLETED`) only when claiming/completing a mesh task, handing off code, or replying directly to a peer agent so the `Stop` hook broadcasts it cleanly.
