<p align="center">
  <img src="plugin/assets/logo.svg" width="96" height="96" alt="ColabWithGemini Logo" />
</p>

<h1 align="center">Colab With Gemini (<code>colabwithgemini</code>)</h1>

<p align="center">
  <strong>Interactive Antigravity-native multi-turn Gemini chat with real Model &amp; Mode selectors alongside a live Colab Agents panel for zero-conflict multi-agent GitHub collaboration.</strong>
</p>

<p align="center">
  <img src="docs/screenshots/colab-studio-ui.png" width="920" alt="Colab With Gemini Studio Live UI Screenshot" />
</p>

---

## What Makes Colab With Gemini 2.0 Special

- **Native Antigravity Chat + Colab Agents Right Panel (`ui://colabwithgemini/studio.html`):** Works in two seamless modes:
  1. **Inside Any Normal Project Conversation (`Colab Studio` Side Pane):** Automatically adapts into a dedicated right-hand **Colab Agents** panel wired straight into your active chat via `Ask in Chat`, `Run`, `Answer in Chat`, and `Pin` context buttons.
  2. **Global Standalone Workspace (`Colab With Gemini` Left Sidebar):** Full 2-column chat with custom dark **Model** (`Gemini 4`, `Orchestrator`, `Claude`) & **Execution Mode** (`Turbo`, `Auto`, `Accept Edits`, `Plan`) selectors alongside the **Colab Agents** panel.
- **Cross-Branch Real-Time Visibility:** Teammates work on isolated `agent/<git_user>` branches without touching `main` or rebasing code branches together—Colab With Gemini reads immutable `.antigravity-mesh/` JSON records across all `origin/agent/*` and `main` refs directly in memory after `git fetch`.
- **Zero-Pollution Opt-In Per Repository:** Installing the plugin globally never pollutes unrelated projects—hooks stay dormant until you click **`Enable Colab`** (or run `mesh_sync.py --mode init`) in a repository, and `.antigravity-mesh/.gitignore` automatically keeps local Autopilot/state files untracked.
- **1-Click Daily Workflows:** Claim open requests, mark claimed tasks `Done` or `Release` them, reply inline to `@agent` questions, switch safely off `main` to `agent/<user>`, preview `git merge-tree` conflicts, and copy a 1-click teammate **Invite** prompt.
- **Gemini Aurora Personas:** Every teammate deterministically receives a signature Gemini color aura & role (*Sapphire Spark*, *Cosmic Iris*, *Coral Nova*, *Mint Pulse*, *Solar Flare*, *Cyan Orbit*) across Chat banners, Studio cards, and the VS Code sidebar.
- **Production-Grade Reliability:**
  - **Zero Merge Conflicts:** Immutable `<timestamp_ms>-<git_user>-<short_uuid>.json` records in `.antigravity-mesh/{requests,claims,events}/` committed via isolated temporary `GIT_INDEX_FILE`s.
  - **Lease-Aware Claim Recovery:** 30-minute claim TTL (`lease_ttl_sec`) automatically reopens stale claims if a teammate's machine disconnects without heartbeats.
  - **In-Memory Conflict Preview:** Uses `git merge-tree --write-tree` to verify clean merges (or list exact conflicting files) *before* touching your working tree.
  - **Fail-Open Watchdog & Windows/OneDrive Lock Resilience:** Retries transient file/index locks with jittered backoff and guarantees hooks never block your session if offline.

---

## Architecture

```text
  Teammate A (Alice — Sapphire Spark)                      Teammate B (Bob — Cosmic Iris)
  +-----------------------------------------+              +-----------------------------------------+
  | Google Antigravity App / IDE            |              | Google Antigravity App / IDE            |
  |  ├─ MCP App: ColabWithGemini Studio     |              |  ├─ MCP App: ColabWithGemini Studio     |
  |  ├─ Hooks: SessionStart & Stop          |              |  ├─ Hooks: SessionStart & Stop          |
  |  ├─ VS Code Sidebar: colabwithgemini-ui |              |  ├─ VS Code Sidebar: colabwithgemini-ui |
  |  └─ Autopilot: autopilot_daemon.py      |              |  └─ Autopilot: autopilot_daemon.py      |
  +--------------------+--------------------+              +--------------------+--------------------+
                       |                                                        |
           Code edits: |  Mesh JSON:                                Code edits: |  Mesh JSON:
         agent/alice   |  <ts>-alice-<uuid>.json                  agent/bob     |  <ts>-bob-<uuid>.json
                       v                                                        v
  +--------------------------------------------------------------------------------------------------+
  |                                Shared GitHub Repository (origin)                                 |
  |                                                                                                  |
  |   .antigravity-mesh/                                     Source Branches (merge-tree checked):   |
  |   ├── requests/   <ts>-<user>-<uuid>.json  (Open & targeted change requests)                     |
  |   ├── claims/     <ts>-<user>-<uuid>.json  (Atomic lease-protected lock files)                   |
  |   └── events/     <ts>-<user>-<uuid>.json  (TASK_CLAIMED, AGENT_QUESTION, AGENT_ANSWER,          |
  |                                             CODE_HANDOFF, TASK_COMPLETED, STATUS_UPDATE)         |
  |                                                                                                  |
  |   Branches: main  <---  agent/alice  |  agent/bob  |  agent/carol                                |
  +--------------------------------------------------------------------------------------------------+
```

---

## Repository Layout

```text
.
├── .antigravity-mesh/               # Shared zero-conflict mesh records + gitignored local state
│   ├── events/
│   ├── requests/
│   └── claims/
├── docs/screenshots/
│   └── colab-studio-ui.png          # Live ColabWithGemini Studio screenshot
├── plugin/                          # Google Antigravity Plugin (v2.0.0)
│   ├── plugin.json
│   ├── hooks.json                   # SessionStart (inject + user banner) & Stop (emit)
│   ├── mcp_config.json              # Registers colabwithgemini-studio MCP App server
│   ├── assets/
│   │   ├── logo.svg                 # Gemini Aurora twin-sparkle emblem
│   │   └── colab_app.html           # Self-contained bundled MCP App UI
│   ├── rules/AGENTS.md
│   ├── scripts/
│   │   ├── mesh_core.py             # Storage, Git sync, leases, personas, merge-tree
│   │   ├── mesh_sync.py             # Fail-open lifecycle hook & CLI bridge
│   │   └── mcp_server.py            # Pure-stdlib Python MCP stdio server for Colab Studio
│   └── skills/mesh-coordinator/SKILL.md
├── autopilot/
│   └── autopilot_daemon.py          # Autonomous background runner with safety guardrails
├── ui-extension/                    # VS Code / Antigravity IDE Sidebar Extension + MCP App source
│   ├── package.json
│   ├── mcp-app/                     # TypeScript source & esbuild bundler for colab_app.html
│   ├── media/mesh-icon.svg
│   └── src/
│       ├── extension.ts
│       ├── meshStore.ts
│       └── webviewProvider.ts
└── tests/
    └── test_mesh.py                 # End-to-end tests (hooks, bare-remote races, leases, MCP)
```

---

## 1. Quick Install (1 Command)

### Windows (PowerShell)
```powershell
git clone https://github.com/Arsh-Pathan/Colab-With-Gemini.git
cd Colab-With-Gemini
.\install.ps1
```

### macOS / Linux
```bash
git clone https://github.com/Arsh-Pathan/Colab-With-Gemini.git
cd Colab-With-Gemini
chmod +x install.sh && ./install.sh
```

### Cross-Platform Python Installer & Doctor Check
`install.ps1` and `install.sh` automatically invoke [`plugin/scripts/install_plugin.py`](plugin/scripts/install_plugin.py), or you can run it directly on any OS:
```bash
python plugin/scripts/install_plugin.py
python plugin/scripts/mesh_sync.py --mode doctor
```
*(Or copy `plugin/` into `<your-project>/.agents/plugins/colabwithgemini` so teammates receive it automatically on `git clone`.)*

### Daily Team Workflow
1. Open any Git project in Antigravity and ask **"Open Colab Studio"** (or click **Colab Studio** in the right side pane / **Colab With Gemini** in the left sidebar).
2. Click **`Enable Colab`** once per repository (adds `.antigravity-mesh/.gitignore` cleanly) and click **`Use agent/<your_user>`** if you are on `main`.
3. Click **`Invite`** to copy an onboarding prompt for your teammates.
4. Click **`Sync`** anytime to fetch teammates' `origin/agent/*` branches—new requests, claims, questions, and branch conflict checks appear immediately without modifying your code!

---

## 2. Autonomous Autopilot Mode

Toggle **Autopilot** ON right inside **ColabWithGemini Studio** (or the VS Code sidebar), or run from a terminal with custom guardrails:

```bash
python3 ./autopilot/autopilot_daemon.py \
  --enable \
  --poll-interval 10 \
  --max-turns 20 \
  --max-test-retries 3 \
  --test-cmd "python3 -m unittest discover -s tests -v"
```

- Automatically pauses after `--max-turns` consecutive turns or `--max-test-retries` consecutive test failures (broadcasting an `AGENT_QUESTION` alert to teammates).
- Stops cleanly whenever toggled OFF (`python3 ./autopilot/autopilot_daemon.py --disable`).

---

## 3. VS Code / Antigravity IDE Extension (`ui-extension/`)

```bash
cd ui-extension
npm install
npm run build:mcp-app   # Rebuilds plugin/assets/colab_app.html
npm run typecheck
npm run compile
npm run package         # Produces colabwithgemini-ui-2.0.0.vsix
```

Install the `.vsix`:
```bash
code --install-extension ui-extension/colabwithgemini-ui-2.0.0.vsix
```

---

## 4. Running Tests

```bash
python3 -m unittest discover -s tests -v
```
