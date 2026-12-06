import * as crypto from 'crypto';
import * as path from 'path';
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
            vscode.window.showWarningMessage(`Colab With Gemini Sync: ${res.message}`);
          }
          await this.refresh(res.message);
          break;
        }
        case 'copyInvite': {
          const snap = await this.store.getSnapshot();
          const note = String(msg.note ?? '').trim();
          const text = note ? `${snap.invitePrompt}\n\nNote from @${snap.agentId}: ${note}` : snap.invitePrompt;
          await vscode.env.clipboard.writeText(text);
          vscode.window.showInformationMessage('Colab With Gemini teammate invite prompt copied to clipboard.');
          await this.refresh('Invite prompt copied to clipboard');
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
          const priority = String(msg.priority ?? 'normal') as 'critical' | 'high' | 'normal' | 'low';
          if (!title && !description) {
            return;
          }
          const res = await this.store.submitChangeRequest(title, description, targetAgent, priority);
          if (!res.ok) {
            vscode.window.showWarningMessage(`Colab With Gemini Request: ${res.message}`);
          }
          await this.refresh(res.message);
          break;
        }
        case 'submitQuestion': {
          const title = String(msg.title ?? '').trim();
          const description = String(msg.description ?? '').trim();
          const targetAgent = String(msg.targetAgent ?? 'all').trim();
          if (!title && !description) {
            return;
          }
          const res = await this.store.submitPeerQuestion(title || description, description, targetAgent);
          if (!res.ok) {
            vscode.window.showWarningMessage(`Colab With Gemini Question: ${res.message}`);
          }
          await this.refresh(res.message);
          break;
        }
        case 'openFile': {
          const relFile = String(msg.file ?? '').trim();
          if (!relFile) {
            return;
          }
          const full = path.resolve(this.store.getWorkspaceRoot(), relFile);
          try {
            const doc = await vscode.workspace.openTextDocument(full);
            await vscode.window.showTextDocument(doc, { preview: true });
          } catch {
            vscode.window.showWarningMessage(`Could not open file: ${relFile}`);
          }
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
<title>Colab With Gemini</title>
<style>
  :root {
    --ag-bg: var(--vscode-sideBar-background, #0e0e10);
    --ag-surface: #161618;
    --ag-card: var(--vscode-editor-background, #1b1b1e);
    --ag-fg: var(--vscode-foreground, #e4e4e7);
    --ag-fg-2: #b4b6bc;
    --ag-fg-muted: var(--vscode-descriptionForeground, #7d8088);
    --ag-line: var(--vscode-panel-border, rgba(255,255,255,0.08));
    --ag-line-strong: rgba(255,255,255,0.16);
    --ag-hover: rgba(255,255,255,0.05);
    --ag-fill: rgba(255,255,255,0.07);
    --ag-accent: #a8c7fa;
    --ag-send-bg: #f3c499;
    --ag-send-fg: #141416;
    --ag-success: #68c179;
    --ag-warning: #d8b554;
    --ag-error: #e06c75;
    --r-sm: 5px;
    --r-md: 8px;
    --r-lg: 10px;
  }
  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.14) transparent; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family, "Google Sans", system-ui, sans-serif);
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--ag-fg);
    background: var(--ag-bg);
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  button { cursor: pointer; font: inherit; color: inherit; }
  code {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    padding: 1px 4px;
    border-radius: var(--r-sm);
    background: var(--ag-fill);
    color: var(--ag-fg-2);
  }
  .header {
    padding: 10px 12px 0;
    border-bottom: 1px solid var(--ag-line);
    background: var(--ag-bg);
  }
  .header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .brand { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .brand-title { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub-meta { font-size: 11px; color: var(--ag-fg-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .tabs { display: flex; gap: 14px; margin-top: 8px; overflow-x: auto; scrollbar-width: none; }
  .tabs::-webkit-scrollbar { display: none; }
  .tab {
    position: relative;
    height: 30px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 12px;
    font-weight: 500;
  }
  .tab:hover { color: var(--ag-fg); }
  .tab.active { color: var(--ag-fg); }
  .tab.active::after {
    content: "";
    position: absolute;
    left: 0; right: 0; bottom: 0;
    height: 2px;
    background: var(--ag-fg);
  }

  .btn {
    height: 26px;
    padding: 0 9px;
    border-radius: var(--r-md);
    font-size: 11.5px;
    font-weight: 500;
    border: 1px solid var(--ag-line);
    background: var(--ag-surface);
    color: var(--ag-fg-2);
  }
  .btn:hover:not(:disabled) { background: var(--ag-card); border-color: var(--ag-line-strong); color: var(--ag-fg); }
  .btn:disabled { opacity: 0.4; cursor: default; }

  .viewport {
    flex: 1;
    overflow-y: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .seg-row { display: flex; gap: 3px; }
  .seg {
    height: 22px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid var(--ag-line);
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 11px;
  }
  .seg.active { background: var(--ag-fill); color: var(--ag-fg); }

  .turn {
    padding-bottom: 10px;
    border-bottom: 1px solid var(--ag-line);
  }
  .turn:last-child { border-bottom: 0; }
  .turn-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; margin-bottom: 4px; }
  .kind { font-family: monospace; font-size: 10px; padding: 1px 6px; border-radius: 5px; background: var(--ag-surface); border: 1px solid var(--ag-line); color: var(--ag-fg-muted); }
  .body { font-size: 12px; color: var(--ag-fg-2); white-space: pre-wrap; word-break: break-word; }
  .tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; align-items: center; }
  .tag { font-size: 10.5px; padding: 1px 5px; border-radius: var(--r-sm); background: var(--ag-fill); color: var(--ag-fg-muted); }
  .tag.ok { color: var(--ag-success); }
  .tag.err { color: var(--ag-error); }

  .surface-card {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: var(--r-lg);
    padding: 9px 10px;
  }

  /* Antigravity-style 18px rounded pill bottom composer */
  .composer-wrap {
    padding: 6px 10px 10px;
    background: var(--ag-bg);
    flex: none;
  }
  .composer-pill {
    background: var(--ag-card);
    border: 1px solid rgba(255,255,255,0.14);
    border-radius: 18px;
    padding: 9px 10px 8px 12px;
    box-shadow: 0 4px 18px rgba(0,0,0,0.35);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .composer-pill:focus-within { border-color: rgba(255,255,255,0.26); }
  .composer-textarea {
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--ag-fg);
    font: inherit;
    font-size: 12.5px;
    line-height: 1.4;
    resize: none;
    min-height: 34px;
    max-height: 84px;
    padding: 0;
  }
  .composer-textarea::placeholder { color: var(--ag-fg-muted); }
  .composer-textarea:focus { outline: none; }

  .composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 4px; flex-wrap: wrap; }
  .bar-left, .bar-right { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .bar-icon-btn {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ag-fg-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
  }
  .bar-icon-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .popover-anchor { position: relative; display: inline-flex; }
  .trigger-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 7px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ag-fg);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    max-width: 132px;
    white-space: nowrap;
  }
  .trigger-btn:hover, .trigger-btn.active { background: var(--ag-hover); }
  .trigger-btn.muted { color: var(--ag-fg-muted); }
  .trigger-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dark-pop {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    min-width: 170px;
    max-height: 220px;
    overflow-y: auto;
    background: var(--ag-card);
    border: 1px solid var(--ag-line-strong);
    border-radius: 9px;
    padding: 4px;
    box-shadow: 0 12px 28px rgba(0,0,0,0.65);
    z-index: 90;
    display: none;
    flex-direction: column;
    gap: 2px;
  }
  .dark-pop.open { display: flex; }
  .pop-opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    border: 0;
    border-radius: 6px;
    padding: 5px 8px;
    background: transparent;
    color: var(--ag-fg-2);
    font-size: 11.5px;
    text-align: left;
  }
  .pop-opt:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .pop-opt.sel { background: var(--ag-fill); color: var(--ag-fg); font-weight: 500; }

  .turbo-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 6px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 11px;
    font-weight: 500;
  }
  .turbo-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .turbo-btn.on { color: var(--ag-fg); }

  .circle-send {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 0;
    background: rgba(255,255,255,0.14);
    color: var(--ag-fg-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .circle-send.ready, .circle-send:hover {
    background: var(--ag-send-bg);
    color: var(--ag-send-fg);
  }
  .toast { font-size: 11px; color: var(--ag-fg-muted); padding: 4px 12px 0; }
</style>
</head>
<body>
  <div class="header">
    <div class="header-row">
      <div class="brand">
        <svg width="16" height="16" viewBox="0 0 256 256" fill="none">
          <defs>
            <linearGradient id="sg1" x1="36" y1="36" x2="174" y2="178" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#A8C7FA"/><stop offset="45%" stop-color="#4285F4"/><stop offset="100%" stop-color="#1D4ED8"/>
            </linearGradient>
            <linearGradient id="sg2" x1="128" y1="120" x2="220" y2="218" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#7DD3FC"/><stop offset="55%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#2563EB"/>
            </linearGradient>
            <mask id="sbMask">
              <rect x="0" y="0" width="256" height="256" fill="white"/>
              <path d="M174 108 C174 142 150 168 114 168 C150 168 174 194 174 228 C174 194 198 168 234 168 C198 168 174 142 174 108 Z" fill="black"/>
            </mask>
          </defs>
          <path d="M104 30 C104 75 75 106 28 106 C75 106 104 137 104 182 C104 137 133 106 180 106 C133 106 104 75 104 30 Z" fill="url(#sg1)" mask="url(#sbMask)"/>
          <path d="M174 118 C174 146 156 168 126 168 C156 168 174 190 174 218 C174 190 192 168 222 168 C192 168 174 146 174 118 Z" fill="url(#sg2)"/>
        </svg>
        <span class="brand-title">Colab With Gemini</span>
      </div>
      <div style="display:flex;gap:5px">
        <button class="btn" id="inviteBtn" title="Copy prompt to invite a teammate">Invite</button>
        <button class="btn" id="syncBtn" title="git pull --rebase">Sync</button>
      </div>
    </div>
    <div class="sub-meta" id="identityLine">Loading...</div>

    <div class="tabs">
      <button class="tab active" data-tab="feed">Activity</button>
      <button class="tab" data-tab="kanban">Board</button>
      <button class="tab" data-tab="roster">Agents</button>
      <button class="tab" data-tab="branches">Branches</button>
    </div>
  </div>

  <div class="toast" id="toastMsg" style="display:none"></div>
  <div class="viewport" id="viewport"></div>

  <div class="composer-wrap">
    <form class="composer-pill" id="composerForm">
      <textarea id="cInput" class="composer-textarea" rows="2" placeholder="Describe a feature request, @ to mention, Enter to send"></textarea>
      <div class="composer-bar">
        <div class="bar-left">
          <button type="button" class="bar-icon-btn" id="modeToggleBtn" title="Switch Request / Question">+</button>
          <div class="popover-anchor">
            <button type="button" class="trigger-btn" id="targetTriggerBtn" title="Select Target Agent">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                <defs>
                  <linearGradient id="g4v" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#EA4335"/><stop offset="34%" stop-color="#FBBC04"/><stop offset="68%" stop-color="#34A853"/><stop offset="100%" stop-color="#4285F4"/>
                  </linearGradient>
                </defs>
                <path d="M12 2C12 7.5 7.5 12 2 12C7.5 12 12 16.5 12 22C12 16.5 16.5 12 22 12C16.5 12 12 7.5 12 2Z" fill="url(#g4v)"/>
              </svg>
              <span class="trigger-txt" id="targetLabel">Request · @all</span>
            </button>
            <div class="dark-pop" id="targetPop"></div>
          </div>
          <div class="popover-anchor" id="prioAnchor">
            <button type="button" class="trigger-btn muted" id="prioTriggerBtn" title="Select Priority">
              <span class="trigger-txt" id="prioLabel">Normal</span>
            </button>
            <div class="dark-pop" id="prioPop"></div>
          </div>
        </div>
        <div class="bar-right">
          <button type="button" class="turbo-btn" id="apToggleBtn" title="Toggle Autopilot Mode">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M8 2.2 3.2 4.2v3.6c0 3 2 5.2 4.8 6 2.8-.8 4.8-3 4.8-6V4.2L8 2.2Z"/>
            </svg>
            <span id="apStateLabel">Manual</span>
          </button>
          <button type="submit" class="circle-send" id="cSubmit" title="Submit (Enter)">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3.5 8h9M8.8 4.2 12.5 8l-3.7 3.8"/>
            </svg>
          </button>
        </div>
      </div>
    </form>
  </div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  let snap = null;
  let tab = 'feed';
  let filter = 'all';
  let mode = 'request';
  let targetVal = 'all';
  let prioVal = 'normal';

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function relTime(ms, iso) {
    if (!ms) return iso || '';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return sec + 's ago';
    if (sec < 3600) return Math.floor(sec / 60) + 'm ago';
    if (sec < 86400) return Math.floor(sec / 3600) + 'h ago';
    return new Date(ms).toLocaleDateString();
  }

  function closeAllPops() {
    document.getElementById('targetPop').classList.remove('open');
    document.getElementById('prioPop').classList.remove('open');
  }

  function updateTargetSelect() {
    const prefix = mode === 'request' ? 'Request' : 'Question';
    document.getElementById('targetLabel').textContent = prefix + ' · @' + targetVal;
    const prioCap = prioVal.charAt(0).toUpperCase() + prioVal.slice(1);
    document.getElementById('prioLabel').textContent = prioCap;

    const prioPop = document.getElementById('prioPop');
    prioPop.innerHTML = ['normal', 'high', 'critical', 'low'].map(p =>
      '<button type="button" class="pop-opt ' + (prioVal === p ? 'sel' : '') + '" data-pick-prio="' + p + '">' +
        '<span>' + p.charAt(0).toUpperCase() + p.slice(1) + '</span>' +
      '</button>'
    ).join('');
    prioPop.querySelectorAll('[data-pick-prio]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        prioVal = btn.dataset.pickPrio;
        closeAllPops();
        updateTargetSelect();
      });
    });

    const pop = document.getElementById('targetPop');
    const peers = snap ? snap.roster.map(r => r.agentId) : [];
    const options = ['all', ...peers];
    pop.innerHTML = options.map(opt =>
      '<button type="button" class="pop-opt ' + (targetVal === opt ? 'sel' : '') + '" data-pick-target="' + esc(opt) + '">' +
        '<span>' + prefix + ' · @' + esc(opt) + '</span>' +
      '</button>'
    ).join('');
    pop.querySelectorAll('[data-pick-target]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        targetVal = btn.dataset.pickTarget;
        closeAllPops();
        updateTargetSelect();
      });
    });
  }

  function render() {
    if (!snap) return;
    document.getElementById('identityLine').textContent = '@' + snap.agentId + ' · ' + snap.currentBranch;
    const ap = snap.autopilot;
    const apBtn = document.getElementById('apToggleBtn');
    apBtn.classList.toggle('on', Boolean(ap.enabled));
    document.getElementById('apStateLabel').textContent = ap.enabled ? (ap.state === 'Stopped' ? 'Autopilot' : ap.state) : 'Manual';
    updateTargetSelect();

    const vp = document.getElementById('viewport');
    if (tab === 'feed') {
      const items = snap.feed.filter(i => {
        if (filter === 'all') return true;
        if (filter === 'req') return i.kind === 'request' || i.type === 'TASK_CLAIMED' || i.type === 'TASK_COMPLETED';
        if (filter === 'qa') return i.type === 'AGENT_QUESTION' || i.type === 'AGENT_ANSWER';
        return i.type === 'CODE_HANDOFF' || i.type === 'TASK_COMPLETED';
      }).slice().reverse();

      const chips = '<div class="seg-row">' +
        [['all','All'],['req','Requests'],['qa','Questions'],['handoff','Handoffs']].map(([k,lbl]) =>
          '<button class="seg ' + (filter === k ? 'active' : '') + '" data-filter="' + k + '">' + lbl + '</button>'
        ).join('') + '</div>';

      vp.innerHTML = chips + (items.length === 0
        ? '<div style="text-align:center;color:var(--ag-fg-muted);padding:28px 8px">No activity yet.</div>'
        : items.map(i => {
            const files = (i.filesChanged || []).map(f => '<button class="seg" data-file="' + esc(f) + '">' + esc(f) + '</button>').join('');
            return '<div class="turn">' +
              '<div class="turn-head">' +
                '<span><strong>@' + esc(i.agentId) + '</strong> &rarr; @' + esc(i.to || 'all') + '</span>' +
                '<span class="kind">' + esc(i.type) + '</span>' +
              '</div>' +
              (i.title ? '<div style="font-weight:600;margin-bottom:3px">' + esc(i.title) + '</div>' : '') +
              '<div class="body">' + esc(i.message || i.summary) + '</div>' +
              '<div class="tags">' +
                (i.branch ? '<code>' + esc(i.branch) + '</code>' : '') +
                (i.status ? '<span class="tag">' + esc(i.status) + '</span>' : '') +
                '<span class="tag">' + esc(relTime(i.timestampMs, i.createdAt)) + '</span>' +
                files +
              '</div>' +
            '</div>';
          }).join(''));
    } else if (tab === 'kanban') {
      const reqs = snap.feed.filter(i => i.kind === 'request');
      vp.innerHTML = [['Open','open'],['In Progress','claimed'],['Completed','completed']].map(([lbl, st]) => {
        const list = reqs.filter(r => r.status === st);
        return '<div style="font-weight:600;font-size:11.5px;color:var(--ag-fg-muted);margin-top:4px">' + lbl + ' (' + list.length + ')</div>' +
          (list.length === 0
            ? '<div style="color:var(--ag-fg-muted);font-size:11px">Empty</div>'
            : list.map(r => '<div class="surface-card"><div style="font-weight:600">' + esc(r.title) + '</div><div class="tags"><span class="tag">' + esc(r.priority || 'normal') + '</span><span class="tag">@' + esc(r.claimedBy || r.agentId) + '</span></div></div>').join(''));
      }).join('');
    } else if (tab === 'roster') {
      vp.innerHTML = snap.roster.map(m =>
        '<div class="surface-card">' +
          '<div class="turn-head"><strong>@' + esc(m.agentId) + (m.isSelf ? ' (you)' : '') + '</strong><span class="tag ' + (m.presence === 'online' ? 'ok' : '') + '">' + esc(m.presence) + '</span></div>' +
          '<div class="tags"><code>' + esc(m.branch) + '</code><span class="tag">' + m.claimedCount + ' active</span><span class="tag ok">' + m.completedCount + ' done</span></div>' +
        '</div>'
      ).join('');
    } else {
      vp.innerHTML = snap.agentBranches.length === 0
        ? '<div style="text-align:center;color:var(--ag-fg-muted);padding:28px 8px">No agent/* branches.</div>'
        : snap.agentBranches.map(b =>
            '<div class="surface-card">' +
              '<div class="turn-head"><code>' + esc(b.branch) + '</code><button class="btn" data-merge="' + esc(b.branch) + '" ' + (!b.cleanMerge || b.aheadCount === 0 ? 'disabled' : '') + '>Merge</button></div>' +
              '<div class="tags"><span class="tag">+' + b.aheadCount + ' / -' + b.behindCount + '</span>' +
              (b.cleanMerge ? '<span class="tag ok">clean merge</span>' : '<span class="tag err">conflict</span>') + '</div>' +
            '</div>'
          ).join('');
    }

    vp.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => { filter = b.dataset.filter; render(); }));
    vp.querySelectorAll('[data-file]').forEach(b => b.addEventListener('click', () => vscode.postMessage({ type: 'openFile', file: b.dataset.file })));
    vp.querySelectorAll('[data-merge]').forEach(b => b.addEventListener('click', () => vscode.postMessage({ type: 'mergeBranch', branch: b.dataset.merge })));
  }

  function submitForm() {
    const inp = document.getElementById('cInput');
    const raw = inp.value.trim();
    if (!raw) return;
    const title = raw.split(/\\r?\\n/)[0].trim();
    vscode.postMessage({
      type: mode === 'request' ? 'submitRequest' : 'submitQuestion',
      title,
      description: raw,
      targetAgent: targetVal,
      priority: prioVal,
    });
    inp.value = '';
    document.getElementById('cSubmit').classList.remove('ready');
  }

  document.getElementById('targetTriggerBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = document.getElementById('targetPop');
    const wasOpen = pop.classList.contains('open');
    closeAllPops();
    updateTargetSelect();
    if (!wasOpen) pop.classList.add('open');
  });
  document.getElementById('prioTriggerBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = document.getElementById('prioPop');
    const wasOpen = pop.classList.contains('open');
    closeAllPops();
    updateTargetSelect();
    if (!wasOpen) pop.classList.add('open');
  });
  document.addEventListener('click', closeAllPops);

  document.getElementById('syncBtn').addEventListener('click', () => vscode.postMessage({ type: 'sync' }));
  document.getElementById('inviteBtn').addEventListener('click', () => vscode.postMessage({ type: 'copyInvite' }));
  document.getElementById('apToggleBtn').addEventListener('click', () => {
    if (!snap) return;
    vscode.postMessage({ type: 'toggleAutopilot', enabled: !snap.autopilot.enabled });
  });
  document.getElementById('modeToggleBtn').addEventListener('click', () => {
    mode = mode === 'request' ? 'question' : 'request';
    document.getElementById('prioAnchor').style.display = mode === 'request' ? 'inline-flex' : 'none';
    document.getElementById('cInput').placeholder = mode === 'request'
      ? 'Describe a feature request, @ to mention, Enter to send'
      : 'Ask @agent a question, Enter to send';
    updateTargetSelect();
  });
  document.getElementById('cInput').addEventListener('input', (e) => {
    document.getElementById('cSubmit').classList.toggle('ready', Boolean(e.target.value.trim()));
  });
  document.getElementById('cInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitForm();
    }
  });
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    tab = b.dataset.tab;
    render();
  }));
  document.getElementById('composerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitForm();
  });
  window.addEventListener('message', (ev) => {
    if (ev.data.type === 'snapshot') {
      snap = ev.data.snapshot;
      render();
      if (ev.data.toastMessage) {
        const t = document.getElementById('toastMsg');
        t.style.display = 'block';
        t.textContent = ev.data.toastMessage;
        setTimeout(() => { t.style.display = 'none'; }, 3200);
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
