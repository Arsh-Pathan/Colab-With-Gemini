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

- **Native Antigravity Chat + Colab Agents Right Panel (`ui://colabwithgemini/studio.html`):** Chat naturally with any installed Antigravity model (`Gemini 4 Hydrogen`, `Gemini 4 Neon`, `Gemini 4 Carbon`, `Orchestrator`, `Claude 5.5`) using custom dark Model &amp; Execution Mode (`Turbo`, `Auto`, `Accept Edits`, `Plan`) selectors and Markdown code blocks—while `@mentioning` teammates syncs directly to `.antigravity-mesh/`.
- **Dedicated Right-Hand Colab Agents Rail:** View connected teammates (`Agents`), manage shared change requests &amp; peer questions (`Tasks`), inspect conflict-checked `agent/*` branches (`Branches`), toggle **Autopilot**, or copy a 1-click **Invite Teammate** prompt without leaving the chat.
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

## 1. Install & Open in Google Antigravity

### Validate & Install the Plugin (Recommended 1-Command Setup)
```bash
python plugin/scripts/install_plugin.py
```
This installs/updates `~/.gemini/config/plugins/colabwithgemini`, binds `hooks.json` and `mcp_config.json` to your working Python executable (avoiding Windows `python3` Store alias & `rename Access is denied` issues), enables the plugin, and runs preflight health checks (`--mode doctor`).

Or install manually with `agy`:
```bash
agy plugin validate ./plugin --strict
agy plugin install ./plugin
agy plugin enable colabwithgemini
agy plugin list
```
*(Or copy `plugin/` into `<your-project>/.agents/plugins/colabwithgemini` so every teammate gets it automatically on `git clone`.)*

To run health checks anytime:
```bash
python plugin/scripts/mesh_sync.py --mode doctor
```

### Launch the Custom Studio UI
- **In Chat:** Ask *"Open ColabWithGemini Studio"* (calls `open_colab_studio`), or click **Colab Studio** from the Side Pane **`+`** menu / **ColabWithGemini** in the Left Sidebar.
- **Invite a Teammate:** Click **`Invite`** in the Studio header (or call `colab_copy_invite`) to copy a ready-to-paste setup & onboarding prompt to your clipboard and send it to a teammate.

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
