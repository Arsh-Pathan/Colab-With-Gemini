import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { MeshSnapshot, MeshStore } from './meshStore';

export class AgentMeshViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'antigravityMesh.panel';

  private view?: vscode.WebviewView;
  private readonly store: MeshStore;

  constructor(private readonly extensionUri: vscode.Uri, store: MeshStore) {
    this.store = store;
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg: { type: string; [key: string]: unknown }) => {
      switch (msg.type) {
        case 'ready':
        case 'refresh': {
          await this.refresh();
          break;
        }
        case 'sync': {
          const res = await this.store.syncWithRemote();
          if (!res.ok) {
            vscode.window.showWarningMessage(`Agent Mesh Sync: ${res.message}`);
          }
          await this.refresh(res.message);
          break;
        }
        case 'toggleAutopilot': {
          const enabled = Boolean(msg.enabled);
          const res = await this.store.toggleAutopilot(enabled);
          await this.refresh(res.message);
          break;
        }
        case 'submitRequest': {
          const title = String(msg.title ?? '').trim();
          const description = String(msg.description ?? '').trim();
          const targetAgent = String(msg.targetAgent ?? 'all').trim();
          const priority = (String(msg.priority ?? 'normal') as 'critical' | 'high' | 'normal' | 'low');
          if (!title && !description) {
            return;
          }
          const res = await this.store.submitChangeRequest(title, description, targetAgent, priority);
          if (!res.ok) {
            vscode.window.showWarningMessage(`Agent Mesh Request: ${res.message}`);
          }
          await this.refresh(res.message);
          break;
        }
        case 'mergeBranch': {
          const branch = String(msg.branch ?? '');
          if (!branch) {
            return;
          }
          const res = await this.store.mergeAgentBranch(branch);
          if (res.ok) {
            vscode.window.showInformationMessage(res.message);
          } else {
            vscode.window.showErrorMessage(res.message);
          }
          await this.refresh(res.message);
          break;
        }
      }
    });

    void this.refresh();
  }

  public async refresh(toastMessage?: string): Promise<void> {
    if (!this.view) {
      return;
    }
    const snapshot: MeshSnapshot = await this.store.getSnapshot();
    await this.view.webview.postMessage({
      type: 'snapshot',
      snapshot,
      toastMessage,
    });
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Agent Mesh</title>
<style>
  :root {
    --radius: 8px;
    --border: var(--vscode-panel-border, rgba(128,128,128,0.25));
    --card-bg: var(--vscode-sideBarSectionHeader-background, rgba(128,128,128,0.08));
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, rgba(128,128,128,0.3));
    --muted: var(--vscode-descriptionForeground);
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --accent-hover: var(--vscode-button-hoverBackground);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  .header {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .identity {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .identity-name {
    font-weight: 700;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .identity-branch {
    font-size: 11px;
    color: var(--muted);
    font-family: var(--vscode-editor-font-family, monospace);
  }
  .btn-secondary {
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 8px;
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn-secondary:hover { opacity: 0.9; }
  .autopilot-card {
    margin: 10px 12px 6px;
    padding: 10px;
    border-radius: var(--radius);
    background: var(--card-bg);
    border: 1px solid var(--border);
  }
  .autopilot-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .autopilot-title {
    font-weight: 700;
    font-size: 12px;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #64748b;
    display: inline-block;
  }
  .status-dot.Idle { background: #22c55e; }
  .status-dot.Syncing { background: #38bdf8; animation: pulse 1s infinite; }
  .status-dot.AgentThinking { background: #a855f7; animation: pulse 0.9s infinite; }
  .status-dot.Waiting { background: #f59e0b; }
  .status-dot.Paused { background: #ef4444; }
  .status-dot.Stopped { background: #64748b; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

  .switch {
    position: relative;
    display: inline-block;
    width: 36px;
    height: 20px;
    flex-shrink: 0;
  }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider {
    position: absolute;
    cursor: pointer;
    inset: 0;
    background: rgba(128,128,128,0.4);
    border-radius: 999px;
    transition: .2s;
  }
  .slider:before {
    position: absolute;
    content: "";
    height: 14px;
    width: 14px;
    left: 3px;
    bottom: 3px;
    background: white;
    border-radius: 50%;
    transition: .2s;
  }
  input:checked + .slider { background: #22c55e; }
  input:checked + .slider:before { transform: translateX(16px); }

  .autopilot-meta {
    margin-top: 6px;
    font-size: 11px;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .error-banner {
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(239, 68, 68, 0.14);
    border: 1px solid rgba(239, 68, 68, 0.4);
    color: var(--vscode-errorForeground, #f87171);
    font-size: 11px;
  }
  .section-bar {
    padding: 6px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .filter-pills {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .pill {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 10px;
    cursor: pointer;
  }
  .pill.active {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: var(--accent);
  }
  .feed-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 4px 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .feed-item {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 8px 10px;
    background: var(--vscode-editor-background);
  }
  .feed-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-bottom: 4px;
    font-size: 10px;
  }
  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 4px;
    font-weight: 700;
    font-size: 10px;
    letter-spacing: 0.02em;
  }
  .badge-CHANGE_REQUEST { background: rgba(56,189,248,0.18); color: #38bdf8; }
  .badge-TASK_CLAIMED { background: rgba(168,85,247,0.18); color: #c084fc; }
  .badge-AGENT_QUESTION { background: rgba(245,158,11,0.2); color: #fbbf24; }
  .badge-AGENT_ANSWER { background: rgba(34,197,94,0.18); color: #4ade80; }
  .badge-CODE_HANDOFF { background: rgba(99,102,241,0.2); color: #818cf8; }
  .badge-TASK_COMPLETED { background: rgba(16,185,129,0.2); color: #34d399; }
  .badge-STATUS_UPDATE { background: rgba(148,163,184,0.2); color: #94a3b8; }

  .route-line {
    font-size: 11px;
    font-weight: 600;
    margin-bottom: 4px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }
  .branch-tag {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--card-bg);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .feed-body {
    font-size: 12px;
    line-height: 1.4;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .branches-box {
    border-top: 1px solid var(--border);
    padding: 8px 12px;
    max-height: 135px;
    overflow-y: auto;
    background: var(--card-bg);
  }
  .branches-header {
    font-size: 11px;
    font-weight: 700;
    margin-bottom: 6px;
    display: flex;
    justify-content: space-between;
  }
  .branch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 0;
    font-size: 11px;
  }
  .composer {
    border-top: 1px solid var(--border);
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: var(--vscode-sideBar-background);
  }
  .composer-controls {
    display: flex;
    gap: 6px;
  }
  select, input[type="text"], textarea {
    width: 100%;
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 6px;
    padding: 6px 8px;
    font-family: inherit;
    font-size: 12px;
  }
  textarea { resize: vertical; min-height: 52px; max-height: 120px; }
  .btn-primary {
    background: var(--accent);
    color: var(--accent-fg);
    border: none;
    border-radius: 6px;
    padding: 7px 10px;
    font-weight: 600;
    font-size: 12px;
    cursor: pointer;
  }
  .btn-primary:hover { background: var(--accent-hover); }
  .empty-state {
    text-align: center;
    color: var(--muted);
    padding: 24px 8px;
    font-size: 12px;
  }
  .toast {
    font-size: 11px;
    color: var(--muted);
    padding: 0 12px 4px;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="identity">
      <div class="identity-name" id="agentIdentity">Loading Agent Mesh...</div>
      <div class="identity-branch" id="branchInfo">branch: ...</div>
    </div>
    <button class="btn-secondary" id="syncBtn" title="git pull --rebase">Sync</button>
  </div>

  <div class="autopilot-card">
    <div class="autopilot-row">
      <div class="autopilot-title">
        <span class="status-dot Stopped" id="statusDot"></span>
        <span>Autopilot: <span id="statusLabel">Stopped</span></span>
      </div>
      <label class="switch" title="Toggle Autonomous Autopilot Mode">
        <input type="checkbox" id="autopilotToggle" />
        <span class="slider"></span>
      </label>
    </div>
    <div class="autopilot-meta" id="autopilotMeta"></div>
    <div class="error-banner" id="autopilotError" style="display:none;"></div>
  </div>

  <div class="section-bar">
    <div class="filter-pills">
      <button class="pill active" data-filter="all">All</button>
      <button class="pill" data-filter="request">Requests</button>
      <button class="pill" data-filter="qa">Q&amp;A</button>
      <button class="pill" data-filter="handoff">Handoffs</button>
    </div>
    <span id="countsLabel" style="font-size:10px;color:var(--muted);"></span>
  </div>

  <div class="toast" id="toastMsg" style="display:none;"></div>

  <div class="feed-scroll" id="feedList">
    <div class="empty-state">Watching .antigravity-mesh/ for agent activity...</div>
  </div>

  <div class="branches-box" id="branchesBox" style="display:none;">
    <div class="branches-header">
      <span>Agent Branches</span>
      <span id="mainBranchLabel" style="color:var(--muted);font-weight:400;"></span>
    </div>
    <div id="branchesList"></div>
  </div>

  <form class="composer" id="requestForm">
    <input type="text" id="reqTitle" placeholder="Feature or change request title..." required />
    <textarea id="reqDesc" placeholder="Describe the task, acceptance criteria, or files..."></textarea>
    <div class="composer-controls">
      <select id="reqTarget">
        <option value="all">@all agents</option>
      </select>
      <select id="reqPriority" style="max-width:105px;">
        <option value="normal">Normal</option>
        <option value="high">High</option>
        <option value="critical">Critical</option>
        <option value="low">Low</option>
      </select>
      <button type="submit" class="btn-primary" style="white-space:nowrap;">Send</button>
    </div>
  </form>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  let currentSnapshot = null;
  let currentFilter = 'all';

  const els = {
    agentIdentity: document.getElementById('agentIdentity'),
    branchInfo: document.getElementById('branchInfo'),
    syncBtn: document.getElementById('syncBtn'),
    statusDot: document.getElementById('statusDot'),
    statusLabel: document.getElementById('statusLabel'),
    autopilotToggle: document.getElementById('autopilotToggle'),
    autopilotMeta: document.getElementById('autopilotMeta'),
    autopilotError: document.getElementById('autopilotError'),
    countsLabel: document.getElementById('countsLabel'),
    toastMsg: document.getElementById('toastMsg'),
    feedList: document.getElementById('feedList'),
    branchesBox: document.getElementById('branchesBox'),
    mainBranchLabel: document.getElementById('mainBranchLabel'),
    branchesList: document.getElementById('branchesList'),
    requestForm: document.getElementById('requestForm'),
    reqTitle: document.getElementById('reqTitle'),
    reqDesc: document.getElementById('reqDesc'),
    reqTarget: document.getElementById('reqTarget'),
    reqPriority: document.getElementById('reqPriority'),
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTime(ms, iso) {
    if (ms) {
      return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
    return iso || '';
  }

  function dotClass(state) {
    if (state === 'Agent Thinking') return 'AgentThinking';
    if (state === 'Waiting on Peer Agent') return 'Waiting';
    return state || 'Stopped';
  }

  function matchesFilter(item) {
    if (currentFilter === 'all') return true;
    if (currentFilter === 'request') return item.kind === 'request' || item.type === 'TASK_CLAIMED' || item.type === 'TASK_COMPLETED';
    if (currentFilter === 'qa') return item.type === 'AGENT_QUESTION' || item.type === 'AGENT_ANSWER';
    if (currentFilter === 'handoff') return item.type === 'CODE_HANDOFF' || item.type === 'TASK_COMPLETED';
    return true;
  }

  function render() {
    if (!currentSnapshot) return;
    const s = currentSnapshot;
    els.agentIdentity.textContent = '@' + s.agentId;
    els.branchInfo.textContent = 'branch: ' + s.currentBranch + ' (target: agent/' + s.gitUser + ')';

    els.autopilotToggle.checked = Boolean(s.autopilot.enabled);
    els.statusLabel.textContent = s.autopilot.state;
    els.statusDot.className = 'status-dot ' + dotClass(s.autopilot.state);

    const metaParts = [
      'Turns: ' + s.autopilot.consecutiveTurns + '/' + s.autopilot.maxTurns,
      'Retries: ' + s.autopilot.consecutiveTestFailures + '/' + s.autopilot.maxTestRetries,
    ];
    if (s.autopilot.activeItemTitle) {
      metaParts.push('Active: ' + s.autopilot.activeItemTitle);
    }
    els.autopilotMeta.textContent = metaParts.join('  •  ');

    if (s.autopilot.lastError) {
      els.autopilotError.style.display = 'block';
      els.autopilotError.textContent = s.autopilot.lastError;
    } else {
      els.autopilotError.style.display = 'none';
    }

    els.countsLabel.textContent = s.openRequestCount + ' open • ' + s.openQuestionCount + ' Qs';

    // Update target agent dropdown preserving selection
    const prevTarget = els.reqTarget.value;
    els.reqTarget.innerHTML = '<option value="all">@all agents</option>' +
      s.knownAgents.map(a => '<option value="' + esc(a) + '">@' + esc(a) + '</option>').join('');
    if ([...els.reqTarget.options].some(o => o.value === prevTarget)) {
      els.reqTarget.value = prevTarget;
    }

    // Feed
    const items = s.feed.filter(matchesFilter).slice().reverse();
    if (items.length === 0) {
      els.feedList.innerHTML = '<div class="empty-state">No mesh messages in this view yet.</div>';
    } else {
      els.feedList.innerHTML = items.map(item => {
        const statusTag = item.status
          ? '<span class="branch-tag">' + esc(item.status + (item.claimedBy ? ' by @' + item.claimedBy : '')) + '</span>'
          : '';
        const branchTag = item.branch ? '<span class="branch-tag">' + esc(item.branch) + '</span>' : '';
        const prioTag = item.priority ? '<span class="branch-tag">' + esc(item.priority.toUpperCase()) + '</span>' : '';
        const body = item.kind === 'request'
          ? '<strong>' + esc(item.title || '') + '</strong>' + (item.message && item.message !== item.title ? '\\n' + esc(item.message) : '')
          : esc(item.message || item.summary);
        return '<div class="feed-item">' +
          '<div class="feed-top">' +
            '<span class="badge badge-' + esc(item.type) + '">' + esc(item.type) + '</span>' +
            '<span style="color:var(--muted);">' + esc(formatTime(item.timestampMs, item.createdAt)) + '</span>' +
          '</div>' +
          '<div class="route-line">' +
            '<span>@' + esc(item.agentId) + ' &rarr; @' + esc(item.to || 'all') + '</span>' +
            branchTag + prioTag + statusTag +
          '</div>' +
          '<div class="feed-body">' + body + '</div>' +
        '</div>';
      }).join('');
    }

    // Branches
    if (s.agentBranches && s.agentBranches.length > 0) {
      els.branchesBox.style.display = 'block';
      els.mainBranchLabel.textContent = 'merge into ' + s.mainBranch;
      els.branchesList.innerHTML = s.agentBranches.map(b => {
        const meta = b.aheadCount + ' ahead' + (b.completed ? ' • ready' : '');
        return '<div class="branch-row">' +
          '<div><strong>' + esc(b.branch) + '</strong> <span style="color:var(--muted);">(' + esc(meta) + ')</span></div>' +
          '<button class="btn-secondary merge-btn" data-branch="' + esc(b.branch) + '">Merge</button>' +
        '</div>';
      }).join('');
      for (const btn of els.branchesList.querySelectorAll('.merge-btn')) {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'mergeBranch', branch: btn.getAttribute('data-branch') });
        });
      }
    } else {
      els.branchesBox.style.display = 'none';
    }
  }

  els.syncBtn.addEventListener('click', () => vscode.postMessage({ type: 'sync' }));
  els.autopilotToggle.addEventListener('change', () => {
    vscode.postMessage({ type: 'toggleAutopilot', enabled: els.autopilotToggle.checked });
  });

  for (const pill of document.querySelectorAll('.pill')) {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      currentFilter = pill.getAttribute('data-filter') || 'all';
      render();
    });
  }

  els.requestForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = els.reqTitle.value.trim();
    const description = els.reqDesc.value.trim();
    if (!title && !description) return;
    vscode.postMessage({
      type: 'submitRequest',
      title,
      description: description || title,
      targetAgent: els.reqTarget.value,
      priority: els.reqPriority.value,
    });
    els.reqTitle.value = '';
    els.reqDesc.value = '';
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'snapshot') {
      currentSnapshot = msg.snapshot;
      render();
      if (msg.toastMessage) {
        els.toastMsg.style.display = 'block';
        els.toastMsg.textContent = msg.toastMessage;
        setTimeout(() => { els.toastMsg.style.display = 'none'; }, 4000);
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
  }
}
