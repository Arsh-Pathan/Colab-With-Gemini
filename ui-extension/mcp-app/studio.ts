import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface Persona {
  key: string;
  title: string;
  role: string;
  primary: string;
  accent: string;
  glow: string;
  glyph: string;
}

interface AutopilotInfo {
  enabled: boolean;
  state: string;
  agent_id: string;
  branch: string;
  consecutive_turns: number;
  max_turns: number;
  consecutive_test_failures: number;
  max_test_retries: number;
  active_item_title?: string | null;
  last_error?: string | null;
}

interface RosterMember {
  agent_id: string;
  git_user: string;
  persona: Persona;
  branch: string;
  presence: 'online' | 'recent' | 'idle';
  claimed_count: number;
  completed_count: number;
  is_self: boolean;
}

interface BranchItem {
  branch: string;
  owner: string;
  persona: Persona;
  ahead: number;
  behind: number;
  clean_merge: boolean;
  conflicts: string[];
  completed: boolean;
}

interface FeedItem {
  id: string;
  kind: 'request' | 'event';
  type: string;
  author: string;
  agent_id: string;
  persona: Persona;
  to: string;
  branch: string;
  timestamp_ms: number;
  created_at: string;
  title?: string;
  summary: string;
  message: string;
  priority?: string;
  status?: string;
  claimed_by?: string;
  answered?: boolean | null;
  files_changed?: string[];
  tests_passed?: boolean | null;
}

interface KanbanCard {
  id: string;
  title: string;
  description?: string;
  priority: string;
  author?: string;
  claimed_by?: string;
  target_agent?: string;
  persona: Persona;
  created_at: string;
}

interface StudioSnapshot {
  workspace_root: string;
  workspace_name: string;
  recent_workspaces?: string[];
  origin_url?: string;
  invite_prompt?: string;
  git_user: string;
  agent_id: string;
  persona: Persona;
  current_branch: string;
  main_branch: string;
  recommended_branch: string;
  active_tab: 'feed' | 'kanban' | 'roster' | 'branches';
  inline_mode?: boolean;
  toast?: string | null;
  counts: {
    open_requests: number;
    active_claims: number;
    expired_claims: number;
    open_questions: number;
    pending_handoffs: number;
    total_events: number;
    teammates: number;
  };
  autopilot: AutopilotInfo;
  roster: RosterMember[];
  branches: BranchItem[];
  kanban: {
    open: KanbanCard[];
    claimed: KanbanCard[];
    completed: KanbanCard[];
  };
  feed: FeedItem[];
}

const app = new App({ name: 'ColabWithGemini', version: '2.0.0' }, {});

let snapshot: StudioSnapshot | null = null;
let currentTab: 'feed' | 'kanban' | 'roster' | 'branches' = 'feed';
let feedFilter: 'all' | 'requests' | 'qa' | 'handoffs' = 'all';
let composerMode: 'request' | 'question' = 'request';
let composerOpen = false;
let inviteModalOpen = false;
let workspaceModalOpen = false;
let inviteNoteDraft = '';
let busyLabel: string | null = null;
let canSendMessage = false;
let canUpdateContext = false;
let toastTimer: number | undefined;

  /* Crisp 14-16px monochrome Antigravity-style stroke SVG icons */
const ICONS = {
  geminiBrand: `<svg width="18" height="18" viewBox="0 0 256 256" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="gP" x1="36" y1="36" x2="176" y2="176" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#4285F4"/>
        <stop offset="48%" stop-color="#8B5CF6"/>
        <stop offset="100%" stop-color="#EC4899"/>
      </linearGradient>
      <linearGradient id="gS" x1="128" y1="116" x2="224" y2="216" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#38BDF8"/>
        <stop offset="100%" stop-color="#34D399"/>
      </linearGradient>
    </defs>
    <path d="M104 30 C104 75.5 75.5 104 30 104 C75.5 104 104 132.5 104 178 C104 132.5 132.5 104 178 104 C132.5 104 104 75.5 104 30 Z" fill="url(#gP)"/>
    <path d="M174 114 C174 143.2 155.2 162 126 162 C155.2 162 174 180.8 174 210 C174 180.8 192.8 162 222 162 C192.8 162 174 143.2 174 114 Z" fill="url(#gS)"/>
  </svg>`,
  folder: `<svg class="icon" viewBox="0 0 16 16"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z"/></svg>`,
  send: `<svg class="icon" viewBox="0 0 16 16"><path d="M8 12.5V3.5M4.2 7.2 8 3.5l3.8 3.7"/></svg>`,
  invite: `<svg class="icon" viewBox="0 0 16 16"><path d="M6.5 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM2 13.5c0-2.2 2-3.8 4.5-3.8s4.5 1.6 4.5 3.8M12.5 5.5v4M10.5 7.5h4"/></svg>`,
  sync: `<svg class="icon" viewBox="0 0 16 16"><path d="M13.5 8a5.5 5.5 0 0 1-9.4 3.9M2.5 8a5.5 5.5 0 0 1 9.4-3.9M12.2 2.2v2.4h-2.4M3.8 13.8v-2.4h2.4"/></svg>`,
  copy: `<svg class="icon" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7"/></svg>`,
  branch: `<svg class="icon" viewBox="0 0 16 16"><circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5.5v5M11.5 7.5c0 2-1.5 2.5-3.5 2.5H4.5"/></svg>`,
  file: `<svg class="icon" viewBox="0 0 16 16"><path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z"/><path d="M9.5 2v3.5H13"/></svg>`,
  play: `<svg class="icon" viewBox="0 0 16 16"><path d="M4.5 3.2 12.5 8l-8 4.8V3.2Z"/></svg>`,
  pin: `<svg class="icon" viewBox="0 0 16 16"><path d="M9.5 2.5 13.5 6.5 12 8l-1.5-.5-3 3 .5 1.5L6.5 13.5 4.2 11.2 2 13.5M4.8 10.6 2.5 8.3 4 6.8l1.5.5 3-3L8 2.8 9.5 2.5"/></svg>`,
  close: `<svg class="icon" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  plus: `<svg class="icon" viewBox="0 0 16 16"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>`,
  check: `<svg class="icon" viewBox="0 0 16 16"><path d="M3.2 8.4 6.4 11.6 12.8 4.8"/></svg>`,
};

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ms: number, iso: string): string {
  if (ms > 0) {
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  return iso || '';
}

function renderAvatar(handle: string, persona?: Persona): string {
  const clean = handle.replace(/^@/, '').replace(/-agent$/, '');
  const initials = clean
    .split(/[-_.]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || '')
    .join('') || 'AG';
  const dotColor = persona?.primary || '#8e918f';
  return `<span class="avatar" title="${esc(persona?.title || clean)}">
    ${esc(initials)}
    <span class="avatar-pip" style="background:${esc(dotColor)}"></span>
  </span>`;
}

function computeInviteText(s: StudioSnapshot, note = ''): string {
  const base =
    s.invite_prompt ||
    `Join my ColabWithGemini multi-agent session on \`${s.workspace_name}\`!\n\n` +
      `1. Clone or open \`${s.origin_url || s.workspace_name}\` and pull latest \`${s.main_branch}\`.\n` +
      `2. Verify \`git config user.name\` is set, then run \`git checkout -B agent/<your_git_user>\`.\n` +
      `3. Install & enable ColabWithGemini (\`agy plugin install ./plugin && agy plugin enable colabwithgemini\`).\n` +
      `4. Open Colab Studio (\`open_colab_studio\`), sync \`.antigravity-mesh/\`, and greet \`@${s.agent_id}\`.`;
  return note.trim() ? `${base}\n\nNote from @${s.agent_id}: ${note.trim()}` : base;
}

function showToast(msg: string): void {
  const el = document.getElementById('toastBanner');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('visible');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove('visible');
  }, 3200);
}

async function copyInviteToClipboard(note = ''): Promise<void> {
  if (!snapshot) return;
  const text = computeInviteText(snapshot, note);
  let copiedLocal = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      copiedLocal = true;
    }
  } catch {
    // Fallback below
  }
  if (!copiedLocal) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      // Ignore
    }
  }
  if (!window.location.search.includes('demo=1')) {
    await invokeServerTool('colab_copy_invite', { note });
  } else {
    showToast('Invite prompt copied to clipboard');
  }
}

async function invokeServerTool(name: string, args: Record<string, unknown> = {}): Promise<void> {
  if (!snapshot) return;
  busyLabel = name;
  renderApp();
  try {
    const res = await app.callServerTool({
      name,
      arguments: { workspace: snapshot.workspace_root, ...args },
    });
    busyLabel = null;
    const sc = (res as { structuredContent?: StudioSnapshot })?.structuredContent;
    if (sc) {
      snapshot = sc;
      if (sc.toast) showToast(sc.toast.replace(/^[✓⚠]\s*/, ''));
    }
    renderApp();
  } catch (err) {
    busyLabel = null;
    showToast(`Action failed: ${err instanceof Error ? err.message : String(err)}`);
    renderApp();
  }
}

async function dispatchToConversation(promptText: string): Promise<void> {
  if (!canSendMessage) {
    showToast('Open Colab Studio in a conversation Side Pane to run tasks in chat');
    return;
  }
  try {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: promptText }],
    });
    showToast('Dispatched to conversation');
  } catch (err) {
    showToast(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function attachItemContext(summaryText: string): Promise<void> {
  if (!canUpdateContext) {
    showToast('Context pin requires an active conversation');
    return;
  }
  try {
    await app.updateModelContext({
      content: [{ type: 'text', text: summaryText }],
    });
    showToast('Attached to next prompt');
  } catch (err) {
    showToast(`Attach failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function openFileInSidePane(relFile: string): Promise<void> {
  if (!snapshot) return;
  const normalizedRoot = snapshot.workspace_root.replace(/\\/g, '/').replace(/\/$/, '');
  const cleanRel = relFile.replace(/\\/g, '/').replace(/^\//, '');
  const uri = normalizedRoot.startsWith('/')
    ? `file://${normalizedRoot}/${cleanRel}`
    : `file:///${normalizedRoot}/${cleanRel}`;
  try {
    await (app as unknown as { request: (req: unknown) => Promise<unknown> }).request({
      method: 'com.google.antigravity/toggle-aux-pane',
      params: { tabType: 'fileView', uri },
    });
  } catch {
    showToast(cleanRel);
  }
}

function renderFeedSection(s: StudioSnapshot): string {
  const filtered = s.feed
    .filter((item) => {
      if (feedFilter === 'all') return true;
      if (feedFilter === 'requests')
        return item.kind === 'request' || item.type === 'TASK_CLAIMED' || item.type === 'TASK_COMPLETED';
      if (feedFilter === 'qa') return item.type === 'AGENT_QUESTION' || item.type === 'AGENT_ANSWER';
      if (feedFilter === 'handoffs') return item.type === 'CODE_HANDOFF' || item.type === 'TASK_COMPLETED';
      return true;
    })
    .slice()
    .reverse();

  const toolbar = `
    <div class="toolbar-row">
      <div class="seg-group">
        ${(
          [
            ['all', 'All'],
            ['requests', 'Requests'],
            ['qa', 'Questions'],
            ['handoffs', 'Handoffs'],
          ] as const
        )
          .map(
            ([key, label]) =>
              `<button class="seg-btn ${feedFilter === key ? 'active' : ''}" data-feed-filter="${key}">${label}</button>`,
          )
          .join('')}
      </div>
      <span class="spacer"></span>
      <span class="muted-xs">${filtered.length} events</span>
    </div>`;

  if (filtered.length === 0) {
    return (
      toolbar +
      `<div class="empty-state">
        <div class="empty-title">No mesh events yet</div>
        <div class="empty-desc">Create a change request or ask a peer agent a question using the bar below.</div>
      </div>`
    );
  }

  const rows = filtered
    .map((item) => {
      const isSelfTarget = item.to === s.agent_id;
      const filesHtml =
        item.files_changed && item.files_changed.length > 0
          ? `<div class="file-list">
              ${item.files_changed
                .slice(0, 6)
                .map(
                  (f) =>
                    `<button class="code-chip" data-open-file="${esc(f)}" title="Open in Side Pane">${ICONS.file}<span>${esc(f)}</span></button>`,
                )
                .join('')}
            </div>`
          : '';

      const stateChip = item.status
        ? `<span class="meta-chip ${item.status === 'completed' ? 'ok' : ''}">${esc(item.status)}${item.claimed_by ? ` · @${esc(item.claimed_by)}` : ''}</span>`
        : item.type === 'AGENT_QUESTION'
          ? `<span class="meta-chip ${item.answered ? 'ok' : 'warn'}">${item.answered ? 'answered' : 'awaiting reply'}</span>`
          : '';

      const actions: string[] = [];
      if (canSendMessage && (item.status === 'open' || (item.type === 'AGENT_QUESTION' && !item.answered))) {
        const prompt =
          item.type === 'AGENT_QUESTION'
            ? `Answer peer question ${item.id} from @${item.agent_id}: "${item.message}" and emit an AGENT_ANSWER mesh-event.`
            : `Claim and implement request ${item.id} ("${item.title || item.summary}") on branch ${s.recommended_branch}, run tests, and emit TASK_COMPLETED.`;
        actions.push(
          `<button class="ghost-btn" data-dispatch="${esc(prompt)}">${ICONS.play}<span>Run</span></button>`,
        );
      }
      if (canUpdateContext) {
        const ctxText = `[ColabWithGemini ${item.type} ${item.id}] @${item.agent_id} -> @${item.to}: ${item.title ? item.title + ' — ' : ''}${item.message}`;
        actions.push(
          `<button class="ghost-btn" data-attach="${esc(ctxText)}" title="Attach to next message">${ICONS.pin}<span>Attach</span></button>`,
        );
      }

      return `
      <article class="feed-card">
        <div class="feed-card-head">
          <div class="actor-line">
            ${renderAvatar(item.agent_id, item.persona)}
            <span class="actor-name">@${esc(item.agent_id)}</span>
            <span class="actor-arrow">→</span>
            <span class="actor-target ${isSelfTarget ? 'mention-me' : ''}">@${esc(item.to || 'all')}</span>
            <span class="dot-sep">·</span>
            <span class="muted-xs">${esc(formatTime(item.timestamp_ms, item.created_at))}</span>
          </div>
          <span class="kind-tag kind-${esc(item.type)}">${esc(item.type.replace(/_/g, ' '))}</span>
        </div>
        ${item.title ? `<div class="feed-card-title">${esc(item.title)}</div>` : ''}
        <div class="feed-card-body">${esc(item.message || item.summary)}</div>
        ${filesHtml}
        <div class="feed-card-foot">
          <div class="chip-row">
            ${item.branch ? `<span class="code-tag">${ICONS.branch}<span>${esc(item.branch)}</span></span>` : ''}
            ${item.priority ? `<span class="meta-chip prio-${esc(item.priority)}">${esc(item.priority)}</span>` : ''}
            ${stateChip}
          </div>
          <div class="action-row">${actions.join('')}</div>
        </div>
      </article>`;
    })
    .join('');

  return `${toolbar}<div class="stack">${rows}</div>`;
}

function renderKanbanSection(s: StudioSnapshot): string {
  const renderCol = (title: string, items: KanbanCard[], colKind: string) => `
    <div class="board-col">
      <div class="board-col-head">
        <span class="board-col-title">${esc(title)}</span>
        <span class="tab-count">${items.length}</span>
      </div>
      <div class="board-col-list">
        ${
          items.length === 0
            ? `<div class="board-empty">Empty</div>`
            : items
                .map((c) => {
                  const dispatchPrompt = `Claim and implement request ${c.id} ("${c.title}: ${c.description || ''}") on branch ${s.recommended_branch}.`;
                  return `
                  <div class="board-card">
                    <div class="board-card-meta">
                      <span class="meta-chip prio-${esc(c.priority)}">${esc(c.priority)}</span>
                      <span class="muted-xs">@${esc(c.claimed_by || c.author || 'team')}</span>
                    </div>
                    <div class="board-card-title">${esc(c.title)}</div>
                    ${c.description && c.description !== c.title ? `<div class="board-card-desc">${esc(c.description.slice(0, 120))}</div>` : ''}
                    ${
                      colKind === 'open' && canSendMessage
                        ? `<div style="margin-top:8px"><button class="btn-subtle full-w" data-dispatch="${esc(dispatchPrompt)}">${ICONS.play}<span>Claim & Run</span></button></div>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
        }
      </div>
    </div>`;

  return `
    <div class="board-grid">
      ${renderCol('Open', s.kanban.open, 'open')}
      ${renderCol('In Progress', s.kanban.claimed, 'claimed')}
      ${renderCol('Completed', s.kanban.completed, 'completed')}
    </div>`;
}

function renderRosterSection(s: StudioSnapshot): string {
  return `
    <div class="roster-list">
      ${s.roster
        .map(
          (m) => `
        <div class="member-row">
          <div class="member-main">
            ${renderAvatar(m.agent_id, m.persona)}
            <div class="member-info">
              <div class="member-title">
                <span class="actor-name">@${esc(m.agent_id)}</span>
                ${m.is_self ? '<span class="self-tag">you</span>' : ''}
                <span class="live-pip ${esc(m.presence)}" title="${esc(m.presence)}"></span>
              </div>
              <div class="muted-xs">
                ${esc(m.persona.title)} · <code>${esc(m.branch)}</code> · ${m.claimed_count} active · ${m.completed_count} completed
              </div>
            </div>
          </div>
          <div class="action-row">
            <button class="ghost-btn" data-ping-agent="${esc(m.agent_id)}">Ask</button>
            <button class="btn-subtle" data-assign-agent="${esc(m.agent_id)}">Assign</button>
          </div>
        </div>`,
        )
        .join('')}
    </div>`;
}

function renderBranchesSection(s: StudioSnapshot): string {
  if (!s.branches || s.branches.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-title">No isolated agent branches</div>
        <div class="empty-desc">Implementation edits happen on <code>agent/&lt;git_user&gt;</code> branches to keep <code>${esc(s.main_branch)}</code> conflict-free.</div>
      </div>`;
  }

  return `
    <div class="stack">
      ${s.branches
        .map(
          (b) => `
        <div class="member-row">
          <div class="member-main">
            ${renderAvatar(b.owner, b.persona)}
            <div class="member-info">
              <div class="member-title">
                <code>${esc(b.branch)}</code>
                ${b.completed ? '<span class="meta-chip ok">completed</span>' : ''}
                ${
                  b.clean_merge
                    ? '<span class="meta-chip ok">clean merge</span>'
                    : '<span class="meta-chip err">conflict</span>'
                }
              </div>
              <div class="muted-xs">
                +${b.ahead} ahead / -${b.behind} behind <code>${esc(s.main_branch)}</code>
                ${!b.clean_merge && b.conflicts.length ? ` · ${esc(b.conflicts.join(', '))}` : ''}
              </div>
            </div>
          </div>
          <button
            class="btn-primary-sm"
            data-merge-branch="${esc(b.branch)}"
            ${!b.clean_merge || b.ahead === 0 ? 'disabled' : ''}
          >
            Merge into ${esc(s.main_branch)}
          </button>
        </div>`,
        )
        .join('')}
    </div>`;
}

function renderApp(): void {
  const root = document.getElementById('app');
  if (!root) return;

  if (!snapshot) {
    root.innerHTML = `<div class="empty-state"><div class="muted-xs">Loading ColabWithGemini...</div></div>`;
    return;
  }

  const s = snapshot;
  const ap = s.autopilot;
  const dotClass =
    ap.state === 'Stopped'
      ? 'off'
      : ap.state === 'Paused'
        ? 'err'
        : ap.state === 'Waiting on Peer Agent'
          ? 'warn'
          : 'live-ok';

  const bodyHtml =
    currentTab === 'feed'
      ? renderFeedSection(s)
      : currentTab === 'kanban'
        ? renderKanbanSection(s)
        : currentTab === 'roster'
          ? renderRosterSection(s)
          : renderBranchesSection(s);

  root.innerHTML = `
    <div class="ag-shell ${s.inline_mode ? 'inline-card' : ''}">
      <header class="ag-header">
        <div class="ag-header-top">
          <div class="ag-brand">
            ${ICONS.geminiBrand}
            <h1 class="ag-title">Colab With Gemini</h1>
            <button class="ws-chip" id="wsBtn" title="${esc(s.workspace_root)}">
              ${ICONS.folder}<span>${esc(s.workspace_name)}</span>
            </button>
            <span class="ag-subtitle"><code>@${esc(s.agent_id)}</code> · <code>${esc(s.current_branch)}</code></span>
          </div>

          <div class="ag-actions">
            <label class="ag-autopilot" title="Autonomous Autopilot (${ap.consecutive_turns}/${ap.max_turns} turns)">
              <span class="status-pip ${dotClass}"></span>
              <span class="ap-text">${esc(ap.state)}</span>
              <span class="switch">
                <input type="checkbox" id="apToggle" ${ap.enabled ? 'checked' : ''} />
                <span class="switch-track"></span>
              </span>
            </label>

            <button class="btn-subtle ${inviteModalOpen ? 'active' : ''}" id="inviteBtn" title="Copy prompt to invite a teammate">
              ${ICONS.invite}<span>Invite</span>
            </button>

            <button class="ghost-btn" id="syncBtn" title="Sync mesh with origin (git pull --rebase)" ${busyLabel ? 'disabled' : ''}>
              ${ICONS.sync}<span>${busyLabel === 'colab_sync_remote' ? 'Syncing' : 'Sync'}</span>
            </button>
          </div>
        </div>

        <nav class="ag-tabs" role="tablist">
          <button class="ag-tab ${currentTab === 'feed' ? 'active' : ''}" data-tab="feed">
            Activity <span class="tab-count">${s.feed.length}</span>
          </button>
          <button class="ag-tab ${currentTab === 'kanban' ? 'active' : ''}" data-tab="kanban">
            Board <span class="tab-count">${s.counts.open_requests}</span>
          </button>
          <button class="ag-tab ${currentTab === 'roster' ? 'active' : ''}" data-tab="roster">
            Agents <span class="tab-count">${s.counts.teammates}</span>
          </button>
          <button class="ag-tab ${currentTab === 'branches' ? 'active' : ''}" data-tab="branches">
            Branches <span class="tab-count">${s.branches.length}</span>
          </button>
        </nav>
      </header>

      ${ap.last_error ? `<div class="error-bar">${esc(ap.last_error)}</div>` : ''}

      ${
        workspaceModalOpen
          ? `<section class="invite-panel">
              <div class="invite-head">
                <div>
                  <div class="invite-title">Switch Workspace</div>
                  <div class="muted-xs">Current: <code>${esc(s.workspace_root)}</code></div>
                </div>
                <button class="icon-only-btn" id="closeWsBtn" title="Close">${ICONS.close}</button>
              </div>
              ${
                s.recent_workspaces && s.recent_workspaces.length > 0
                  ? `<div class="chip-row">${s.recent_workspaces
                      .map(
                        (w) =>
                          `<button class="btn-subtle ${w === s.workspace_root ? 'active' : ''}" data-switch-ws="${esc(w)}">${ICONS.folder}<span>${esc(w.split(/[\\/]/).filter(Boolean).pop() || w)}</span></button>`,
                      )
                      .join('')}</div>`
                  : ''
              }
              <form id="wsForm" style="display:flex;gap:6px">
                <input type="text" class="ag-input" id="wsPathInput" value="${esc(s.workspace_root)}" placeholder="Paste absolute path to git repository..." />
                <button type="submit" class="btn-primary-sm">Open</button>
              </form>
            </section>`
          : ''
      }

      ${
        inviteModalOpen
          ? `<section class="invite-panel">
              <div class="invite-head">
                <div>
                  <div class="invite-title">Invite Teammate to <code>${esc(s.workspace_name)}</code></div>
                  <div class="muted-xs">Share this prompt so a teammate's Antigravity agent clones, isolates its branch, and joins the mesh without Git conflicts.</div>
                </div>
                <button class="icon-only-btn" id="closeInviteBtn" title="Close">${ICONS.close}</button>
              </div>
              <input
                type="text"
                class="ag-input"
                id="inviteNoteInput"
                value="${esc(inviteNoteDraft)}"
                placeholder="Optional note or initial task focus for your teammate..."
              />
              <pre class="invite-code" id="invitePreviewBox">${esc(computeInviteText(s, inviteNoteDraft))}</pre>
              <div class="invite-foot">
                <button class="btn-primary-sm" id="copyInviteConfirmBtn">
                  ${ICONS.copy}<span>Copy Invite Prompt</span>
                </button>
              </div>
            </section>`
          : ''
      }

      <main class="ag-main">
        <div class="ag-container">
          ${bodyHtml}
        </div>
      </main>

      <footer class="ag-composer">
        <div class="ag-container">
          ${
            !composerOpen
              ? `<div class="composer-collapsed">
                  <button class="composer-trigger" data-open-composer="request">
                    ${ICONS.plus}<span>New change request or sub-task...</span>
                  </button>
                  <button class="btn-subtle" data-open-composer="question">Ask @agent</button>
                </div>`
              : `<form id="colabForm" class="composer-expanded">
                  <div class="composer-top">
                    <div class="seg-group">
                      <button type="button" class="seg-btn ${composerMode === 'request' ? 'active' : ''}" data-composer-mode="request">Change Request</button>
                      <button type="button" class="seg-btn ${composerMode === 'question' ? 'active' : ''}" data-composer-mode="question">Agent Question</button>
                    </div>
                    <button type="button" class="icon-only-btn" id="closeComposerBtn" title="Close">${ICONS.close}</button>
                  </div>
                  <input
                    type="text"
                    class="ag-input"
                    id="compTitle"
                    placeholder="${composerMode === 'request' ? 'Summary title...' : 'Question for peer agent...'}"
                    required
                  />
                  <textarea
                    class="ag-textarea"
                    id="compBody"
                    rows="2"
                    placeholder="${composerMode === 'request' ? 'Acceptance criteria, files, or context...' : 'Additional details (optional)...'}"
                  ></textarea>
                  <div class="composer-actions">
                    <select class="ag-select" id="compTarget">
                      <option value="all">@all agents</option>
                      ${s.roster
                        .map((m) => `<option value="${esc(m.agent_id)}">@${esc(m.agent_id)}</option>`)
                        .join('')}
                    </select>
                    ${
                      composerMode === 'request'
                        ? `<select class="ag-select" id="compPrio">
                            <option value="normal">Priority: Normal</option>
                            <option value="high">Priority: High</option>
                            <option value="critical">Priority: Critical</option>
                            <option value="low">Priority: Low</option>
                          </select>`
                        : ''
                    }
                    <span class="spacer"></span>
                    <button type="submit" class="send-pill-btn" ${busyLabel ? 'disabled' : ''} title="Submit">
                      ${ICONS.send}<span>${composerMode === 'request' ? 'Submit' : 'Send'}</span>
                    </button>
                  </div>
                </form>`
          }
        </div>
      </footer>
    </div>`;

  bindHandlers();
}

function bindHandlers(): void {
  document.getElementById('wsBtn')?.addEventListener('click', () => {
    workspaceModalOpen = !workspaceModalOpen;
    if (workspaceModalOpen) inviteModalOpen = false;
    renderApp();
  });

  document.getElementById('closeWsBtn')?.addEventListener('click', () => {
    workspaceModalOpen = false;
    renderApp();
  });

  document.querySelectorAll<HTMLElement>('[data-switch-ws]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ws = btn.dataset.switchWs;
      if (!ws || !snapshot) return;
      workspaceModalOpen = false;
      snapshot.workspace_root = ws;
      void invokeServerTool('colab_get_snapshot', { workspace: ws, tab: currentTab });
    });
  });

  document.getElementById('wsForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = (document.getElementById('wsPathInput') as HTMLInputElement | null)?.value.trim();
    if (!val || !snapshot) return;
    workspaceModalOpen = false;
    snapshot.workspace_root = val;
    void invokeServerTool('colab_get_snapshot', { workspace: val, tab: currentTab });
  });

  document.getElementById('syncBtn')?.addEventListener('click', () => {
    void invokeServerTool('colab_sync_remote');
  });

  document.getElementById('inviteBtn')?.addEventListener('click', () => {
    inviteModalOpen = !inviteModalOpen;
    renderApp();
    if (inviteModalOpen) {
      void copyInviteToClipboard(inviteNoteDraft);
    }
  });

  document.getElementById('closeInviteBtn')?.addEventListener('click', () => {
    inviteModalOpen = false;
    renderApp();
  });

  const noteInput = document.getElementById('inviteNoteInput') as HTMLInputElement | null;
  noteInput?.addEventListener('input', () => {
    inviteNoteDraft = noteInput.value;
    const preview = document.getElementById('invitePreviewBox');
    if (preview && snapshot) {
      preview.textContent = computeInviteText(snapshot, inviteNoteDraft);
    }
  });

  document.getElementById('copyInviteConfirmBtn')?.addEventListener('click', () => {
    void copyInviteToClipboard(inviteNoteDraft);
  });

  const apToggle = document.getElementById('apToggle') as HTMLInputElement | null;
  apToggle?.addEventListener('change', () => {
    void invokeServerTool('colab_toggle_autopilot', { enabled: apToggle.checked });
  });

  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentTab = (btn.dataset.tab as typeof currentTab) || 'feed';
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-feed-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      feedFilter = (btn.dataset.feedFilter as typeof feedFilter) || 'all';
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.openFile) void openFileInSidePane(btn.dataset.openFile);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-dispatch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.dispatch) void dispatchToConversation(btn.dataset.dispatch);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-attach]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.attach) void attachItemContext(btn.dataset.attach);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-merge-branch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const br = btn.dataset.mergeBranch;
      if (br) void invokeServerTool('colab_merge_branch', { branch: br });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-ping-agent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      composerMode = 'question';
      composerOpen = true;
      renderApp();
      const sel = document.getElementById('compTarget') as HTMLSelectElement | null;
      if (sel && btn.dataset.pingAgent) sel.value = btn.dataset.pingAgent;
      (document.getElementById('compTitle') as HTMLInputElement | null)?.focus();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-assign-agent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      composerMode = 'request';
      composerOpen = true;
      renderApp();
      const sel = document.getElementById('compTarget') as HTMLSelectElement | null;
      if (sel && btn.dataset.assignAgent) sel.value = btn.dataset.assignAgent;
      (document.getElementById('compTitle') as HTMLInputElement | null)?.focus();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-composer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      composerMode = (btn.dataset.openComposer as 'request' | 'question') || 'request';
      composerOpen = true;
      renderApp();
      (document.getElementById('compTitle') as HTMLInputElement | null)?.focus();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-composer-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      composerMode = (btn.dataset.composerMode as 'request' | 'question') || 'request';
      renderApp();
    });
  });

  document.getElementById('closeComposerBtn')?.addEventListener('click', () => {
    composerOpen = false;
    renderApp();
  });

  const form = document.getElementById('colabForm') as HTMLFormElement | null;
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const titleEl = document.getElementById('compTitle') as HTMLInputElement | null;
    const bodyEl = document.getElementById('compBody') as HTMLTextAreaElement | null;
    const targetEl = document.getElementById('compTarget') as HTMLSelectElement | null;
    const prioEl = document.getElementById('compPrio') as HTMLSelectElement | null;
    const title = titleEl?.value.trim() || '';
    const body = bodyEl?.value.trim() || title;
    const target = targetEl?.value || 'all';
    if (!title) return;

    composerOpen = false;
    if (composerMode === 'request') {
      void invokeServerTool('colab_submit_request', {
        title,
        description: body,
        target_agent: target,
        priority: prioEl?.value || 'normal',
      });
    } else {
      void invokeServerTool('colab_post_event', {
        event_type: 'AGENT_QUESTION',
        to: target,
        summary: title,
        message: `@${target}: ${title}${body !== title ? '\n' + body : ''}`,
      });
    }
  });
}

app.ontoolinput = () => {
  renderApp();
};

app.ontoolresult = (result) => {
  const sc = (result as { structuredContent?: StudioSnapshot })?.structuredContent;
  if (sc) {
    snapshot = sc;
    if (sc.active_tab) currentTab = sc.active_tab;
    if (sc.toast) showToast(sc.toast.replace(/^[✓⚠]\s*/, ''));
    renderApp();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

const DEMO_SNAPSHOT: StudioSnapshot = {
  workspace_root: 'C:/Projects/WithGemini',
  workspace_name: 'WithGemini',
  origin_url: 'https://github.com/Arsh-Pathan/With-Gemini.git',
  git_user: 'arsh-pathan',
  agent_id: 'arsh-pathan-agent',
  persona: { key: 'sapphire', title: 'Sapphire', role: 'Lead', primary: '#4285F4', accent: '#A8C7FA', glow: 'transparent', glyph: '' },
  current_branch: 'agent/arsh-pathan',
  main_branch: 'main',
  recommended_branch: 'agent/arsh-pathan',
  active_tab: 'feed',
  counts: {
    open_requests: 2,
    active_claims: 2,
    expired_claims: 0,
    open_questions: 1,
    pending_handoffs: 1,
    total_events: 4,
    teammates: 3,
  },
  autopilot: {
    enabled: true,
    state: 'Active',
    agent_id: 'arsh-pathan-agent',
    branch: 'agent/arsh-pathan',
    consecutive_turns: 4,
    max_turns: 20,
    consecutive_test_failures: 0,
    max_test_retries: 3,
    active_item_title: null,
    last_error: null,
  },
  roster: [
    {
      agent_id: 'arsh-pathan-agent',
      git_user: 'arsh-pathan',
      persona: { key: 'sapphire', title: 'Sapphire', role: 'Architect', primary: '#4285F4', accent: '#A8C7FA', glow: '', glyph: '' },
      branch: 'agent/arsh-pathan',
      presence: 'online',
      claimed_count: 1,
      completed_count: 5,
      is_self: true,
    },
    {
      agent_id: 'maya-chen-agent',
      git_user: 'maya-chen',
      persona: { key: 'iris', title: 'Iris', role: 'Backend', primary: '#9B72CB', accent: '#C084FC', glow: '', glyph: '' },
      branch: 'agent/maya-chen',
      presence: 'online',
      claimed_count: 1,
      completed_count: 3,
      is_self: false,
    },
    {
      agent_id: 'liam-dev-agent',
      git_user: 'liam-dev',
      persona: { key: 'mint', title: 'Mint', role: 'Infra', primary: '#7AAE66', accent: '#7AAE66', glow: '', glyph: '' },
      branch: 'agent/liam-dev',
      presence: 'recent',
      claimed_count: 0,
      completed_count: 4,
      is_self: false,
    },
  ],
  branches: [
    {
      branch: 'agent/arsh-pathan',
      owner: 'arsh-pathan',
      persona: { key: 'sapphire', title: 'Sapphire', role: 'Architect', primary: '#4285F4', accent: '#A8C7FA', glow: '', glyph: '' },
      ahead: 3,
      behind: 0,
      clean_merge: true,
      conflicts: [],
      completed: true,
    },
    {
      branch: 'agent/maya-chen',
      owner: 'maya-chen',
      persona: { key: 'iris', title: 'Iris', role: 'Backend', primary: '#9B72CB', accent: '#C084FC', glow: '', glyph: '' },
      ahead: 2,
      behind: 0,
      clean_merge: true,
      conflicts: [],
      completed: false,
    },
  ],
  kanban: {
    open: [
      {
        id: 'req-oauth',
        title: 'Add GitHub Webhook signature verifier',
        description: 'Validate X-Hub-Signature-256 HMAC headers on incoming mesh webhook events.',
        priority: 'high',
        author: 'maya-chen',
        persona: { key: 'iris', title: 'Iris', role: 'Backend', primary: '#9B72CB', accent: '#C084FC', glow: '', glyph: '' },
        created_at: '2m ago',
      },
    ],
    claimed: [
      {
        id: 'req-ui',
        title: 'Implement native Antigravity dark theme & Invite copy action',
        description: 'Align surface tokens with Antigravity dark (#131314) and add 1-click invite prompt.',
        priority: 'high',
        claimed_by: 'arsh-pathan-agent',
        persona: { key: 'sapphire', title: 'Sapphire', role: 'Architect', primary: '#4285F4', accent: '#A8C7FA', glow: '', glyph: '' },
        created_at: '5m ago',
      },
    ],
    completed: [
      {
        id: 'req-lease',
        title: 'Lease-aware stale claim recovery & merge-tree checks',
        priority: 'normal',
        author: 'liam-dev',
        persona: { key: 'mint', title: 'Mint', role: 'Infra', primary: '#7AAE66', accent: '#7AAE66', glow: '', glyph: '' },
        created_at: '18m ago',
      },
    ],
  },
  feed: [
    {
      id: 'ev-1',
      kind: 'event',
      type: 'TASK_COMPLETED',
      author: 'liam-dev',
      agent_id: 'liam-dev-agent',
      persona: { key: 'mint', title: 'Mint', role: 'Infra', primary: '#7AAE66', accent: '#7AAE66', glow: '', glyph: '' },
      to: 'all',
      branch: 'agent/liam-dev',
      timestamp_ms: Date.now() - 720000,
      created_at: '',
      summary: 'Implemented in-memory git merge-tree conflict checks and 30m claim lease TTL.',
      message: 'Implemented in-memory git merge-tree conflict checks and 30m claim lease TTL. All 5 unit and integration tests passing.',
      files_changed: ['plugin/scripts/mesh_core.py', 'tests/test_mesh.py'],
      tests_passed: true,
    },
    {
      id: 'ev-2',
      kind: 'event',
      type: 'CODE_HANDOFF',
      author: 'maya-chen',
      agent_id: 'maya-chen-agent',
      persona: { key: 'iris', title: 'Iris', role: 'Backend', primary: '#9B72CB', accent: '#C084FC', glow: '', glyph: '' },
      to: 'arsh-pathan-agent',
      branch: 'agent/maya-chen',
      timestamp_ms: Date.now() - 240000,
      created_at: '',
      summary: 'MCP stdio snapshot & invite clipboard tool ready on agent/maya-chen.',
      message: '@arsh-pathan-agent: MCP stdio snapshot & OS clipboard invite tool pushed to agent/maya-chen — ready for Studio integration.',
      files_changed: ['plugin/scripts/mcp_server.py'],
      tests_passed: true,
    },
    {
      id: 'req-oauth',
      kind: 'request',
      type: 'CHANGE_REQUEST',
      author: 'maya-chen',
      agent_id: 'maya-chen-agent',
      persona: { key: 'iris', title: 'Iris', role: 'Backend', primary: '#9B72CB', accent: '#C084FC', glow: '', glyph: '' },
      to: 'all',
      branch: 'main',
      timestamp_ms: Date.now() - 95000,
      created_at: '',
      title: 'Add GitHub Webhook signature verifier',
      summary: 'Add GitHub Webhook signature verifier',
      message: 'Validate X-Hub-Signature-256 HMAC headers on incoming mesh push notifications.',
      priority: 'high',
      status: 'open',
    },
    {
      id: 'ev-3',
      kind: 'event',
      type: 'AGENT_QUESTION',
      author: 'maya-chen',
      agent_id: 'maya-chen-agent',
      persona: { key: 'iris', title: 'Iris', role: 'Backend', primary: '#9B72CB', accent: '#C084FC', glow: '', glyph: '' },
      to: 'arsh-pathan-agent',
      branch: 'agent/maya-chen',
      timestamp_ms: Date.now() - 42000,
      created_at: '',
      summary: 'Should the Invite Teammate prompt auto-checkout agent/<git_user>?',
      message: '@arsh-pathan-agent: Should the Invite prompt instruct incoming agents to create agent/<git_user> immediately after cloning?',
      answered: false,
    },
  ],
};

async function boot(): Promise<void> {
  // Default to Antigravity dark mode when opened standalone or before host theme arrives
  applyDocumentTheme('dark');

  if (window.location.search.includes('demo=1')) {
    snapshot = DEMO_SNAPSHOT;
    canSendMessage = true;
    canUpdateContext = true;
    if (window.location.search.includes('invite=1')) {
      inviteModalOpen = true;
    }
    renderApp();
    return;
  }

  renderApp();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  canSendMessage = Boolean(caps?.message);
  canUpdateContext = Boolean(caps?.updateModelContext);

  window.setInterval(async () => {
    if (!snapshot || busyLabel || composerOpen) return;
    try {
      const res = await app.callServerTool({
        name: 'colab_get_snapshot',
        arguments: { workspace: snapshot.workspace_root, tab: currentTab },
      });
      const sc = (res as { structuredContent?: StudioSnapshot })?.structuredContent;
      if (sc) {
        snapshot = sc;
        renderApp();
      }
    } catch {
      // Ignore background poll hiccups
    }
  }, 6000);
}

void boot();
