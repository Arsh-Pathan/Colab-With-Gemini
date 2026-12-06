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
            vscode.window.showWarningMessage(`ColabWithGemini Sync: ${res.message}`);
          }
          await this.refresh(res.message);
          break;
        }
        case 'copyInvite': {
          const snap = await this.store.getSnapshot();
          const note = String(msg.note ?? '').trim();
          const text = note ? `${snap.invitePrompt}\n\nNote from @${snap.agentId}: ${note}` : snap.invitePrompt;
          await vscode.env.clipboard.writeText(text);
          vscode.window.showInformationMessage('ColabWithGemini teammate invite prompt copied to clipboard.');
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
            vscode.window.showWarningMessage(`ColabWithGemini Request: ${res.message}`);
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
            vscode.window.showWarningMessage(`ColabWithGemini Question: ${res.message}`);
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
<title>ColabWithGemini</title>
<style>
  :root {
    --ag-bg: var(--vscode-sideBar-background, #131314);
    --ag-card: var(--vscode-editor-background, #1a1b1e);
    --ag-fg: var(--vscode-foreground, #e3e3e3);
    --ag-fg-muted: var(--vscode-descriptionForeground, #8e918f);
    --ag-line: var(--vscode-panel-border, rgba(255,255,255,0.08));
    --ag-fill: rgba(255,255,255,0.06);
    --ag-field: var(--vscode-input-background, rgba(255,255,255,0.045));
    --ag-accent: #a8c7fa;
    --ag-success: #7aae66;
    --ag-warning: #cab43e;
    --ag-error: #d96570;
    --r-sm: 4px;
    --r-md: 6px;
    --r-lg: 8px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family, "Google Sans", system-ui, sans-serif);
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--ag-fg);
    background: var(--ag-bg);
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  code {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    padding: 1px 4px;
    border-radius: var(--r-sm);
    background: var(--ag-fill);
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
  .brand-title { font-weight: 600; font-size: 13px; }
  .sub-meta { font-size: 11px; color: var(--ag-fg-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .ap-strip {
    margin-top: 8px;
    padding: 6px 9px;
    border-radius: var(--r-md);
    background: var(--ag-card);
    border: 1px solid var(--ag-line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .pip { width: 6px; height: 6px; border-radius: 50%; background: #636769; display: inline-block; }
  .pip.ok { background: var(--ag-success); }
  .pip.warn { background: var(--ag-warning); }
  .pip.err { background: var(--ag-error); }

  .switch { position: relative; width: 24px; height: 14px; display: inline-block; }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider { position: absolute; inset: 0; border-radius: 999px; background: rgba(142,145,143,0.35); cursor: pointer; transition: .15s; }
  .slider::before { content: ""; position: absolute; width: 10px; height: 10px; left: 2px; top: 2px; background: var(--ag-bg); border-radius: 50%; transition: .15s; }
  input:checked + .slider { background: var(--ag-fg); }
  input:checked + .slider::before { transform: translateX(10px); }

  .tabs { display: flex; gap: 14px; margin-top: 8px; }
  .tab {
    position: relative;
    height: 30px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .tab.active { color: var(--ag-fg); }
  .tab.active::after {
    content: "";
    position: absolute;
    left: 0; right: 0; bottom: -1px;
    height: 2px;
    background: var(--ag-fg);
  }

  .btn, .btn-primary {
    height: 26px;
    padding: 0 9px;
    border-radius: var(--r-md);
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    border: 1px solid var(--ag-line);
    background: var(--ag-card);
    color: var(--ag-fg);
  }
  .btn:hover:not(:disabled) { background: var(--ag-fill); }
  .btn-primary {
    background: #e3e3e3;
    color: #131314;
    border-color: transparent;
    font-weight: 600;
  }
  .btn:disabled, .btn-primary:disabled { opacity: 0.4; cursor: default; }

  .viewport {
    flex: 1;
    overflow-y: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .seg-row { display: flex; gap: 4px; margin-bottom: 2px; }
  .seg {
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-sm);
    border: 1px solid var(--ag-line);
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 11px;
    cursor: pointer;
  }
  .seg.active { background: var(--ag-fill); color: var(--ag-fg); }

  .card {
    background: var(--ag-card);
    border: 1px solid var(--ag-line);
    border-radius: var(--r-lg);
    padding: 9px 10px;
  }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; margin-bottom: 4px; }
  .kind { font-family: monospace; font-size: 10px; padding: 1px 5px; border-radius: var(--r-sm); background: var(--ag-fill); color: var(--ag-fg-muted); }
  .body { font-size: 12px; color: var(--ag-fg); white-space: pre-wrap; word-break: break-word; }
  .tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; align-items: center; }
  .tag { font-size: 10.5px; padding: 1px 5px; border-radius: var(--r-sm); background: var(--ag-fill); color: var(--ag-fg-muted); }
  .tag.ok { color: var(--ag-success); }
  .tag.err { color: var(--ag-error); }

  .composer {
    border-top: 1px solid var(--ag-line);
    padding: 9px 12px;
    background: var(--ag-bg);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  input[type="text"], textarea, select {
    width: 100%;
    background: var(--ag-field);
    color: var(--ag-fg);
    border: 1px solid var(--ag-line);
    border-radius: var(--r-md);
    padding: 5px 8px;
    font: inherit;
    font-size: 12px;
  }
  textarea { resize: vertical; min-height: 42px; max-height: 90px; }
  .toast { font-size: 11px; color: var(--ag-fg-muted); padding: 4px 12px 0; }
</style>
</head>
<body>
  <div class="header">
    <div class="header-row">
      <div class="brand">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <path d="M10 2.5C10 7.2 7.2 10 2.5 10C7.2 10 10 12.8 10 17.5C10 12.8 12.8 10 17.5 10C12.8 10 10 7.2 10 2.5Z" fill="#4285F4"/>
          <path d="M17.5 12.5C17.5 15 16 16.5 13.5 16.5C16 16.5 17.5 18 17.5 20.5C17.5 18 19 16.5 21.5 16.5C19 16.5 17.5 15 17.5 12.5Z" fill="#A8C7FA"/>
        </svg>
        <span class="brand-title">Colab With Gemini</span>
      </div>
      <div style="display:flex;gap:5px">
        <button class="btn" id="inviteBtn" title="Copy prompt to invite a teammate">Invite</button>
        <button class="btn" id="syncBtn" title="git pull --rebase">Sync</button>
      </div>
    </div>
    <div class="sub-meta" id="identityLine">Loading...</div>

    <div class="ap-strip">
      <div style="display:flex;align-items:center;gap:6px;font-size:11.5px">
        <span class="pip" id="apDot"></span>
        <span id="apState" style="font-weight:500">Stopped</span>
        <span id="apMeta" style="color:var(--ag-fg-muted);font-size:10.5px"></span>
      </div>
      <label class="switch" title="Toggle Autonomous Autopilot Mode">
        <input type="checkbox" id="apToggle" />
        <span class="slider"></span>
      </label>
    </div>

    <div class="tabs">
      <button class="tab active" data-tab="feed">Activity</button>
      <button class="tab" data-tab="kanban">Board</button>
      <button class="tab" data-tab="roster">Agents</button>
      <button class="tab" data-tab="branches">Branches</button>
    </div>
  </div>

  <div class="toast" id="toastMsg" style="display:none"></div>
  <div class="viewport" id="viewport"></div>

  <form class="composer" id="composerForm">
    <div class="seg-row">
      <button type="button" class="seg active" data-mode="request">Request</button>
      <button type="button" class="seg" data-mode="question">Question</button>
    </div>
    <input type="text" id="cTitle" placeholder="Summary title..." required />
    <textarea id="cDesc" placeholder="Details or context..."></textarea>
    <div style="display:flex;gap:5px">
      <select id="cTarget"><option value="all">@all</option></select>
      <select id="cPrio" style="max-width:90px">
        <option value="normal">Normal</option>
        <option value="high">High</option>
        <option value="critical">Critical</option>
        <option value="low">Low</option>
      </select>
      <button type="submit" class="btn-primary" id="cSubmit">Submit</button>
    </div>
  </form>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  let snap = null;
  let tab = 'feed';
  let filter = 'all';
  let mode = 'request';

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

  function render() {
    if (!snap) return;
    document.getElementById('identityLine').textContent = '@' + snap.agentId + ' · ' + snap.currentBranch;
    const ap = snap.autopilot;
    document.getElementById('apToggle').checked = Boolean(ap.enabled);
    document.getElementById('apState').textContent = ap.state;
    const pipCls = ap.state === 'Stopped' ? '' : ap.state === 'Paused' ? 'err' : ap.state === 'Waiting on Peer Agent' ? 'warn' : 'ok';
    document.getElementById('apDot').className = 'pip ' + pipCls;
    document.getElementById('apMeta').textContent = '(' + ap.consecutiveTurns + '/' + ap.maxTurns + ')';

    const sel = document.getElementById('cTarget');
    const prev = sel.value;
    sel.innerHTML = '<option value="all">@all</option>' +
      snap.roster.map(r => '<option value="' + esc(r.agentId) + '">@' + esc(r.agentId) + '</option>').join('');
    if ([...sel.options].some(o => o.value === prev)) sel.value = prev;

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
            return '<div class="card">' +
              '<div class="card-head">' +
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
            : list.map(r => '<div class="card"><div style="font-weight:600">' + esc(r.title) + '</div><div class="tags"><span class="tag">' + esc(r.priority || 'normal') + '</span><span class="tag">@' + esc(r.claimedBy || r.agentId) + '</span></div></div>').join(''));
      }).join('');
    } else if (tab === 'roster') {
      vp.innerHTML = snap.roster.map(m =>
        '<div class="card">' +
          '<div class="card-head"><strong>@' + esc(m.agentId) + (m.isSelf ? ' (you)' : '') + '</strong><span class="tag ' + (m.presence === 'online' ? 'ok' : '') + '">' + esc(m.presence) + '</span></div>' +
          '<div class="tags"><code>' + esc(m.branch) + '</code><span class="tag">' + m.claimedCount + ' active</span><span class="tag ok">' + m.completedCount + ' done</span></div>' +
        '</div>'
      ).join('');
    } else {
      vp.innerHTML = snap.agentBranches.length === 0
        ? '<div style="text-align:center;color:var(--ag-fg-muted);padding:28px 8px">No agent/* branches.</div>'
        : snap.agentBranches.map(b =>
            '<div class="card">' +
              '<div class="card-head"><code>' + esc(b.branch) + '</code><button class="btn" data-merge="' + esc(b.branch) + '" ' + (!b.cleanMerge || b.aheadCount === 0 ? 'disabled' : '') + '>Merge</button></div>' +
              '<div class="tags"><span class="tag">+' + b.aheadCount + ' / -' + b.behindCount + '</span>' +
              (b.cleanMerge ? '<span class="tag ok">clean merge</span>' : '<span class="tag err">conflict</span>') + '</div>' +
            '</div>'
          ).join('');
    }

    vp.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => { filter = b.dataset.filter; render(); }));
    vp.querySelectorAll('[data-file]').forEach(b => b.addEventListener('click', () => vscode.postMessage({ type: 'openFile', file: b.dataset.file })));
    vp.querySelectorAll('[data-merge]').forEach(b => b.addEventListener('click', () => vscode.postMessage({ type: 'mergeBranch', branch: b.dataset.merge })));
  }

  document.getElementById('syncBtn').addEventListener('click', () => vscode.postMessage({ type: 'sync' }));
  document.getElementById('inviteBtn').addEventListener('click', () => vscode.postMessage({ type: 'copyInvite' }));
  document.getElementById('apToggle').addEventListener('change', (e) => vscode.postMessage({ type: 'toggleAutopilot', enabled: e.target.checked }));
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    tab = b.dataset.tab;
    render();
  }));
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('active', x.dataset.mode === mode));
    document.getElementById('cPrio').style.display = mode === 'request' ? '' : 'none';
  }));
  document.getElementById('composerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = document.getElementById('cTitle').value.trim();
    const description = document.getElementById('cDesc').value.trim();
    if (!title && !description) return;
    vscode.postMessage({
      type: mode === 'request' ? 'submitRequest' : 'submitQuestion',
      title,
      description: description || title,
      targetAgent: document.getElementById('cTarget').value,
      priority: document.getElementById('cPrio').value,
    });
    document.getElementById('cTitle').value = '';
    document.getElementById('cDesc').value = '';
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
