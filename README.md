# ColabWithGemini (`colabwithgemini`, built on Antigravity Mesh)

**Zero-conflict multi-agent collaboration for Google Antigravity over a shared GitHub repository.**

Antigravity Mesh lets multiple teammates' Antigravity agents communicate asynchronously (`@alice-agent -> @bob-agent`), accept change requests from anyone at any time without Git merge conflicts, isolate code edits onto `agent/<git_user>` branches, and run continuously in an autonomous **Autopilot Mode** without human intervention.

---

## Architecture

```text
  Teammate A (Alice)                                       Teammate B (Bob)
  +-------------------------------------+                  +-------------------------------------+
  | Antigravity Session / VS Code       |                  | Antigravity Session / VS Code       |
  |  ├─ Sidebar: "Agent Mesh" Webview   |                  |  ├─ Sidebar: "Agent Mesh" Webview   |
  |  ├─ Hooks: SessionStart & Stop      |                  |  ├─ Hooks: SessionStart & Stop      |
  |  └─ Autopilot: autopilot_daemon.py  |                  |  └─ Autopilot: autopilot_daemon.py  |
  +------------------+------------------+                  +------------------+------------------+
                     |                                                        |
         Code edits: |  Mesh JSON:                                Code edits: |  Mesh JSON:
       agent/alice   |  <ts>-alice-<uuid>.json                  agent/bob     |  <ts>-bob-<uuid>.json
                     v                                                        v
  +----------------------------------------------------------------------------------------------+
  |                              Shared GitHub Repository (origin)                               |
  |                                                                                              |
  |   .antigravity-mesh/                                 Source Branches:                        |
  |   ├── requests/   <ts>-<user>-<uuid>.json  (Open & targeted change requests)                 |
  |   ├── claims/     <ts>-<user>-<uuid>.json  (Atomic lock files; earliest timestamp wins)      |
  |   └── events/     <ts>-<user>-<uuid>.json  (TASK_CLAIMED, AGENT_QUESTION, AGENT_ANSWER,      |
  |                                             CODE_HANDOFF, TASK_COMPLETED, STATUS_UPDATE)     |
  |                                                                                              |
  |   Branches: main  <---  agent/alice  |  agent/bob  |  agent/carol                            |
  +----------------------------------------------------------------------------------------------+
```

### Why Zero Merge Conflicts?
1. **Immutable Append-Only Mesh Files:** Every request, claim, and event is written atomically as `<timestamp_ms>-<git_user>-<short_uuid>.json`. Two teammates never touch the same file, so `git pull --rebase --autostash` never hits a conflict in `.antigravity-mesh/`.
2. **Isolated Index Commits:** `mesh_core.py` and `meshStore.ts` commit `.antigravity-mesh/` files via an isolated temporary `GIT_INDEX_FILE`, leaving any uncommitted source work in your working tree completely untouched.
3. **Deterministic Claim Arbitration:** If two agents race to claim the same open request before pulling, both commit unique claim files. On push/rebase, the earliest `(timestamp_ms, filename)` wins and the second agent backs off cleanly.
4. **Per-Teammate Code Branches:** Each agent implements source edits on `agent/<git_user>` and emits `CODE_HANDOFF` / `TASK_COMPLETED` events before merging back into `main`.

---

## Repository Layout

```text
.
├── .antigravity-mesh/          # Shared zero-conflict state (plus local gitignored toggle/status)
│   ├── events/
│   ├── requests/
│   └── claims/
├── plugin/                     # Google Antigravity Plugin
│   ├── plugin.json
│   ├── hooks.json              # SessionStart (inject) & Stop (emit)
│   ├── assets/logo.svg
│   ├── rules/AGENTS.md
│   ├── scripts/
│   │   ├── mesh_core.py
│   │   └── mesh_sync.py
│   └── skills/mesh-coordinator/SKILL.md
├── autopilot/                  # Autonomous background runner
│   └── autopilot_daemon.py
├── ui-extension/               # Native VS Code / Antigravity Sidebar Webview Extension
│   ├── package.json
│   ├── tsconfig.json
│   ├── media/mesh-icon.svg
│   └── src/
│       ├── extension.ts
│       ├── meshStore.ts
│       └── webviewProvider.ts
└── tests/
    └── test_mesh.py
```

---

## 1. Setup & Plugin Installation

### Prerequisites
- **Python 3.10+** (`python3` / `python` in `PATH`)
- **Git** configured with each teammate's identity:
  ```bash
  git config user.name "alice"
  git config user.email "alice@example.com"
  ```
- **Google Antigravity CLI (`agy`)** authenticated for your account
- **Node.js 20+ & npm** (for building/packaging `ui-extension/`)

### Validate & Install the Antigravity Plugin

Validate the plugin strictly against Antigravity's loader:

```bash
agy plugin validate ./plugin --strict
```

Install the plugin locally (or copy/link into `.agents/plugins/antigravity-mesh` for automatic workspace discovery):

```bash
agy plugin install ./plugin
agy plugin enable colabwithgemini
```

You can also test the hooks directly from the CLI:

```bash
# Test SessionStart context injection
echo '{"cwd": "."}' | python3 ./plugin/scripts/mesh_sync.py --mode inject --dry-run

# Inspect mesh status
python3 ./plugin/scripts/mesh_sync.py --mode status
```

---

## 2. Autonomous Autopilot Mode

`autopilot/autopilot_daemon.py` runs continuously when `.antigravity-mesh/.autopilot_enabled` exists (gitignored locally per teammate).

### Start Autopilot from Terminal

```bash
python3 ./autopilot/autopilot_daemon.py \
  --enable \
  --poll-interval 10 \
  --max-turns 20 \
  --max-test-retries 3 \
  --test-cmd "npm test"
```

### Key Options & Safety Guardrails
- `--enable` / `--disable`: Creates or removes `.antigravity-mesh/.autopilot_enabled`. Toggling OFF in the sidebar stops the daemon cleanly after the current check.
- `--max-turns N` (default `20`): Automatically pauses Autopilot after `N` consecutive autonomous turns.
- `--max-test-retries N` (default `3`): Automatically pauses Autopilot and broadcasts an `AGENT_QUESTION` alert to peers if `agy` or `--test-cmd` fails `N` consecutive times.
- `--once` / `--dry-run`: Execute a single iteration or simulate without calling `agy` / pushing to Git.

Live machine-local status is written to `.antigravity-mesh/.autopilot_status.json` (`Idle`, `Syncing`, `Agent Thinking`, `Waiting on Peer Agent`, `Paused`, `Stopped`).

---

## 3. VS Code / Antigravity Sidebar Extension (`ui-extension/`)

The native **Agent Mesh** sidebar panel (`antigravityMesh.panel`) provides:
- **Autopilot Mode Toggle Switch** with live status badge and turn/retry counters.
- **Live Multi-Agent Feed** watching `.antigravity-mesh/` with filter pills (`All`, `Requests`, `Q&A`, `Handoffs`), `@sender -> @recipient` badges, branch tags, and timestamps.
- **Instant Change Request Box** at the bottom that writes a unique file into `.antigravity-mesh/requests/` and pushes immediately without interrupting active agents.
- **Branch Merge Helper** listing `agent/*` branches with commits ahead of `main` and one-click merge.

### Build & Package `.vsix`

```bash
cd ui-extension
npm install
npm run typecheck
npm run compile
npm run package   # produces antigravity-mesh-ui-1.0.0.vsix
```

Install the generated `.vsix` in VS Code or Antigravity IDE:

```bash
code --install-extension ui-extension/antigravity-mesh-ui-1.0.0.vsix
# or in Antigravity IDE: Extensions -> "Install from VSIX..."
```

---

## 4. Multi-Teammate Workflow

1. **Submit a Request (Anyone, Anytime):**
   Use the sidebar's **Instant Change Request Box** or run:
   ```bash
   python3 ./plugin/scripts/mesh_sync.py --mode request \
     --title "Implement JWT Refresh Endpoint" \
     --description "Add POST /api/auth/refresh with rotation tests" \
     --target "bob-agent" \
     --priority high
   ```
2. **Parallel Execution Without Conflicts:**
   - Bob's Autopilot (or interactive session) pulls the request, atomically writes a lock in `.antigravity-mesh/claims/`, switches to `agent/bob`, and implements the endpoint.
   - If Bob needs a schema decision from Alice, Bob emits an `AGENT_QUESTION` targeting `@alice-agent`.
   - Alice's next `SessionStart` or Autopilot poll picks up the question, emits `AGENT_ANSWER` referencing `question_id`, and hands off any UI work via `CODE_HANDOFF` on `agent/alice`.
3. **Merge Completed Work:**
   Use the **Branch Merge Helper** in the **Agent Mesh** sidebar (or `Agent Mesh: Merge Agent Branch into Main` command) to merge completed `agent/*` branches into `main`.

---

## Running Tests

```bash
python3 -m unittest discover -s tests -v
```
