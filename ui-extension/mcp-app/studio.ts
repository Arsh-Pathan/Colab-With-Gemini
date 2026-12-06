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

const app = new App({ name: 'Colab With Gemini', version: '2.0.0' }, {});

let snapshot: StudioSnapshot | null = null;
let currentTab: 'feed' | 'kanban' | 'roster' | 'branches' = 'feed';
let feedFilter: 'all' | 'requests' | 'qa' | 'handoffs' = 'all';
let composerMode: 'request' | 'question' = 'request';
let composerDraft = '';
let composerTarget = 'all';
let composerPriority: 'normal' | 'high' | 'critical' | 'low' = 'normal';
let inviteModalOpen = false;
let workspaceModalOpen = false;
let inviteNoteDraft = '';
let busyLabel: string | null = null;
let canSendMessage = false;
let canUpdateContext = false;
let toastTimer: number | undefined;

/* Crisp monochrome icons + authentic Google 4-color Gemini sparkle */
const ICONS = {
  gemini4Color: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="g4a" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#EA4335"/>
        <stop offset="34%" stop-color="#FBBC04"/>
        <stop offset="68%" stop-color="#34A853"/>
        <stop offset="100%" stop-color="#4285F4"/>
      </linearGradient>
    </defs>
    <path d="M12 2C12 7.5 7.5 12 2 12C7.5 12 12 16.5 12 22C12 16.5 16.5 12 22 12C16.5 12 12 7.5 12 2Z" fill="url(#g4a)"/>
  </svg>`,
  geminiColabMark: `<svg width="17" height="17" viewBox="0 0 256 256" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="gc1" x1="36" y1="36" x2="176" y2="176" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#4285F4"/>
        <stop offset="50%" stop-color="#8B5CF6"/>
        <stop offset="100%" stop-color="#EC4899"/>
      </linearGradient>
      <linearGradient id="gc2" x1="128" y1="116" x2="224" y2="216" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#38BDF8"/>
        <stop offset="100%" stop-color="#34D399"/>
      </linearGradient>
    </defs>
    <path d="M104 30 C104 75.5 75.5 104 30 104 C75.5 104 104 132.5 104 178 C104 132.5 132.5 104 178 104 C132.5 104 104 75.5 104 30 Z" fill="url(#gc1)"/>
    <path d="M174 114 C174 143.2 155.2 162 126 162 C155.2 162 174 180.8 174 210 C174 180.8 192.8 162 222 162 C192.8 162 174 143.2 174 114 Z" fill="url(#gc2)"/>
  </svg>`,
  pixelBuddy: (active: boolean) => `<svg class="composer-buddy ${active ? 'active' : ''}" width="26" height="22" viewBox="0 0 13 11" shape-rendering="crispEdges" aria-hidden="true">
    <rect x="4" y="0" width="5" height="1" fill="#facc15"/>
    <rect x="4" y="1" width="1" height="1" fill="#facc15"/><rect x="6" y="1" width="1" height="1" fill="#facc15"/><rect x="8" y="1" width="1" height="1" fill="#facc15"/>
    <rect x="3" y="2" width="7" height="6" fill="#38bdf8"/>
    <rect x="2" y="3" width="1" height="4" fill="#0284c7"/>
    <rect x="10" y="3" width="1" height="4" fill="#0284c7"/>
    <rect x="4" y="4" width="2" height="2" fill="#0f172a"/>
    <rect x="7" y="4" width="2" height="2" fill="#0f172a"/>
    <rect x="4" y="4" width="1" height="1" fill="#ffffff"/>
    <rect x="7" y="4" width="1" height="1" fill="#ffffff"/>
    <rect x="5" y="7" width="3" height="1" fill="#e0f2fe"/>
    <rect x="3" y="8" width="2" height="2" fill="#6366f1"/>
    <rect x="8" y="8" width="2" height="2" fill="#6366f1"/>
    <rect x="5" y="8" width="3" height="2" fill="#38bdf8"/>
  </svg>`,
  activity: `<svg class="icon" viewBox="0 0 16 16"><path d="M2 8h2.5l1.8-4.2L9.2 12l1.8-4H14"/></svg>`,
  board: `<svg class="icon" viewBox="0 0 16 16"><rect x="2.2" y="2.5" width="3.5" height="11" rx="1"/><rect x="6.5" y="2.5" width="3.5" height="7.5" rx="1"/><rect x="10.8" y="2.5" width="3" height="9.2" rx="1"/></svg>`,
  agents: `<svg class="icon" viewBox="0 0 16 16"><circle cx="6" cy="5.5" r="2.2"/><path d="M2 13c0-2 1.8-3.3 4-3.3s4 1.3 4 3.3"/><circle cx="11.2" cy="6.2" r="1.7"/><path d="M10.5 9.8c1.7.2 3.2 1.2 3.5 3.2"/></svg>`,
  branch: `<svg class="icon" viewBox="0 0 16 16"><circle cx="4.5" cy="4" r="1.4"/><circle cx="4.5" cy="12" r="1.4"/><circle cx="11.5" cy="6" r="1.4"/><path d="M4.5 5.4v5.2M11.5 7.4c0 1.8-1.4 2.6-3.5 2.6H4.5"/></svg>`,
  invite: `<svg class="icon" viewBox="0 0 16 16"><path d="M6.5 7.5a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6ZM2.2 13.4c0-2 1.9-3.5 4.3-3.5s4.3 1.5 4.3 3.5M12.5 5.5v4M10.5 7.5h4"/></svg>`,
  sync: `<svg class="icon" viewBox="0 0 16 16"><path d="M13.3 8a5.3 5.3 0 0 1-9.1 3.7M2.7 8a5.3 5.3 0 0 1 9.1-3.7M12 2.4v2.3H9.7M4 13.6v-2.3h2.3"/></svg>`,
  copy: `<svg class="icon" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7"/></svg>`,
  file: `<svg class="icon" viewBox="0 0 16 16"><path d="M9.5 2.2H4.5A1.3 1.3 0 0 0 3.2 3.5v9a1.3 1.3 0 0 0 1.3 1.3h7a1.3 1.3 0 0 0 1.3-1.3V5.5L9.5 2.2Z"/><path d="M9.5 2.2v3.3h3.3"/></svg>`,
  shield: `<svg class="icon" viewBox="0 0 16 16"><path d="M8 2.2 3.2 4.2v3.6c0 3 2 5.2 4.8 6 2.8-.8 4.8-3 4.8-6V4.2L8 2.2Z"/><path d="M8 5.5v3M8 10.6h.01"/></svg>`,
  plus: `<svg class="icon" viewBox="0 0 16 16"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>`,
  arrowRight: `<svg class="icon" viewBox="0 0 16 16"><path d="M3.5 8h9M8.8 4.2 12.5 8l-3.7 3.8"/></svg>`,
  play: `<svg class="icon" viewBox="0 0 16 16"><path d="M4.6 3.3 12.2 8l-7.6 4.7V3.3Z"/></svg>`,
  pin: `<svg class="icon" viewBox="0 0 16 16"><path d="M9.5 2.5 13.5 6.5 12 8l-1.5-.5-3 3 .5 1.5L6.5 13.5 4.2 11.2 2 13.5M4.8 10.6 2.5 8.3 4 6.8l1.5.5 3-3L8 2.8 9.5 2.5"/></svg>`,
  close: `<svg class="icon" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  folder: `<svg class="icon" viewBox="0 0 16 16"><path d="M2.2 4.2A1.2 1.2 0 0 1 3.4 3h2.9l1.3 1.4h5a1.2 1.2 0 0 1 1.2 1.2v6.2a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.2Z"/></svg>`,
  chevron: `<svg class="icon icon-xs" viewBox="0 0 16 16"><path d="M4.5 6.2 8 9.8l3.5-3.6"/></svg>`,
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
  const initials =
    clean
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
    `Join my Colab With Gemini multi-agent session on \`${s.workspace_name}\`!\n\n` +
      `1. Clone or open \`${s.origin_url || s.workspace_name}\` and pull latest \`${s.main_branch}\`.\n` +
      `2. Verify \`git config user.name\` is set, then run \`git checkout -B agent/<your_git_user>\`.\n` +
      `3. Install & enable Colab With Gemini (\`agy plugin install ./plugin && agy plugin enable colabwithgemini\`).\n` +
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
    showToast('Sent to active conversation');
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
    showToast('Pinned to your next prompt');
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

function renderActivityStream(s: StudioSnapshot): string {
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

  const filterBar = `
    <div class="stream-toolbar">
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
      <span class="muted-xs">${filtered.length} updates</span>
    </div>`;

  if (filtered.length === 0) {
    return (
      filterBar +
      `<div class="empty-block">
        <div class="empty-title">Your mesh conversation is quiet</div>
        <div class="empty-sub">Type a change request or <code>@agent</code> question in the bar below to start collaborating across machines.</div>
      </div>`
    );
  }

  const turns = filtered
    .map((item) => {
      const isSelfTarget = item.to === s.agent_id;
      const runPrompt =
        item.type === 'AGENT_QUESTION'
          ? `Answer peer question ${item.id} from @${item.agent_id}: "${item.message}" and emit an AGENT_ANSWER mesh-event.`
          : `Claim and implement request ${item.id} ("${item.title || item.summary}") on branch ${s.recommended_branch}, run tests, and emit TASK_COMPLETED.`;
      const attachText = `[Colab With Gemini ${item.type} ${item.id}] @${item.agent_id} -> @${item.to}: ${item.title ? item.title + ' — ' : ''}${item.message}`;

      const filesPill =
        item.files_changed && item.files_changed.length > 0
          ? `<div class="diff-summary-bar">
              <div class="diff-summary-left">
                <span class="diff-count">${item.files_changed.length} file${item.files_changed.length === 1 ? '' : 's'} changed</span>
                <span class="diff-files-inline">${item.files_changed
                  .slice(0, 3)
                  .map((f) => `<button class="inline-file-link" data-open-file="${esc(f)}"><code>${esc(f)}</code></button>`)
                  .join(' ')}</span>
              </div>
              <button class="review-pill-btn" data-open-file="${esc(item.files_changed[0])}">
                ${ICONS.file}<span>Review</span>
              </button>
            </div>`
          : '';

      return `
      <article class="turn-item">
        <div class="turn-head">
          <div class="actor-line">
            ${renderAvatar(item.agent_id, item.persona)}
            <span class="actor-name">@${esc(item.agent_id)}</span>
            <span class="actor-arrow">→</span>
            <span class="actor-target ${isSelfTarget ? 'mention-me' : ''}">@${esc(item.to || 'all')}</span>
            ${item.branch ? `<code class="branch-inline">${esc(item.branch)}</code>` : ''}
          </div>
          <span class="kind-pill kind-${esc(item.type)}">${esc(item.type.replace(/_/g, ' '))}</span>
        </div>

        ${item.title ? `<h3 class="turn-title">${esc(item.title)}</h3>` : ''}
        <div class="turn-body">${esc(item.message || item.summary)}</div>
        ${filesPill}

        <div class="turn-footer">
          <div class="turn-actions">
            ${
              canSendMessage && (item.status === 'open' || (item.type === 'AGENT_QUESTION' && !item.answered))
                ? `<button class="footer-icon-btn" data-dispatch="${esc(runPrompt)}" title="Run in chat">${ICONS.play}<span>Run</span></button>`
                : ''
            }
            ${
              canUpdateContext
                ? `<button class="footer-icon-btn" data-attach="${esc(attachText)}" title="Pin to next prompt">${ICONS.pin}<span>Attach</span></button>`
                : ''
            }
            <button class="footer-icon-btn" data-reply-to="${esc(item.agent_id)}" title="Reply to @${esc(item.agent_id)}">${ICONS.invite}<span>Reply</span></button>
            <span class="muted-xs">${esc(formatTime(item.timestamp_ms, item.created_at))}</span>
          </div>
          <div class="turn-meta-pills">
            ${item.priority ? `<span class="tiny-badge prio-${esc(item.priority)}">${esc(item.priority)}</span>` : ''}
            ${item.status ? `<span class="tiny-badge ${item.status === 'completed' ? 'ok' : ''}">${esc(item.status)}${item.claimed_by ? ` · @${esc(item.claimed_by)}` : ''}</span>` : ''}
            ${item.type === 'AGENT_QUESTION' ? `<span class="tiny-badge ${item.answered ? 'ok' : 'warn'}">${item.answered ? 'answered' : 'awaiting reply'}</span>` : ''}
          </div>
        </div>
      </article>`;
    })
    .join('');

  return `${filterBar}<div class="turn-stream">${turns}</div>`;
}

function renderBoardSection(s: StudioSnapshot): string {
  const renderCol = (title: string, items: KanbanCard[], colKind: string) => `
    <div class="board-col">
      <div class="board-col-head">
        <span>${esc(title)}</span>
        <span class="count-num">${items.length}</span>
      </div>
      <div class="board-col-list">
        ${
          items.length === 0
            ? `<div class="board-empty">No items</div>`
            : items
                .map((c) => {
                  const dispatchPrompt = `Claim and implement request ${c.id} ("${c.title}: ${c.description || ''}") on branch ${s.recommended_branch}.`;
                  return `
                  <div class="board-card">
                    <div class="board-card-top">
                      <span class="tiny-badge prio-${esc(c.priority)}">${esc(c.priority)}</span>
                      <span class="muted-xs">@${esc(c.claimed_by || c.author || 'team')}</span>
                    </div>
                    <div class="board-card-title">${esc(c.title)}</div>
                    ${c.description && c.description !== c.title ? `<div class="board-card-desc">${esc(c.description.slice(0, 120))}</div>` : ''}
                    ${
                      colKind === 'open' && canSendMessage
                        ? `<button class="review-pill-btn full-w" style="margin-top:8px" data-dispatch="${esc(dispatchPrompt)}">${ICONS.play}<span>Claim & Run</span></button>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
        }
      </div>
    </div>`;

  return `<div class="board-grid">
    ${renderCol('Open', s.kanban.open, 'open')}
    ${renderCol('In Progress', s.kanban.claimed, 'claimed')}
    ${renderCol('Completed', s.kanban.completed, 'completed')}
  </div>`;
}

function renderAgentsSection(s: StudioSnapshot): string {
  return `<div class="list-stack">
    ${s.roster
      .map(
        (m) => `
      <div class="surface-row">
        <div class="row-left">
          ${renderAvatar(m.agent_id, m.persona)}
          <div class="row-info">
            <div class="row-title">
              <span class="actor-name">@${esc(m.agent_id)}</span>
              ${m.is_self ? '<span class="tiny-badge">you</span>' : ''}
              <span class="live-dot ${esc(m.presence)}" title="${esc(m.presence)}"></span>
            </div>
            <div class="muted-xs">
              ${esc(m.persona.title)} · <code>${esc(m.branch)}</code> · ${m.claimed_count} active · ${m.completed_count} done
            </div>
          </div>
        </div>
        <div class="row-actions">
          <button class="review-pill-btn" data-reply-to="${esc(m.agent_id)}">Ask</button>
          <button class="review-pill-btn" data-assign-to="${esc(m.agent_id)}">Assign</button>
        </div>
      </div>`,
      )
      .join('')}
  </div>`;
}

function renderBranchesSection(s: StudioSnapshot): string {
  if (!s.branches || s.branches.length === 0) {
    return `<div class="empty-block">
      <div class="empty-title">No isolated agent branches</div>
      <div class="empty-sub">Agents commit edits onto <code>agent/&lt;git_user&gt;</code> branches so <code>${esc(s.main_branch)}</code> never hits merge conflicts.</div>
    </div>`;
  }
  return `<div class="list-stack">
    ${s.branches
      .map(
        (b) => `
      <div class="surface-row">
        <div class="row-left">
          ${renderAvatar(b.owner, b.persona)}
          <div class="row-info">
            <div class="row-title">
              <code>${esc(b.branch)}</code>
              ${b.completed ? '<span class="tiny-badge ok">completed</span>' : ''}
              ${b.clean_merge ? '<span class="tiny-badge ok">clean merge</span>' : '<span class="tiny-badge err">conflict</span>'}
            </div>
            <div class="muted-xs">
              +${b.ahead} ahead / -${b.behind} behind <code>${esc(s.main_branch)}</code>
              ${!b.clean_merge && b.conflicts.length ? ` · ${esc(b.conflicts.join(', '))}` : ''}
            </div>
          </div>
        </div>
        <button class="review-pill-btn" data-merge-branch="${esc(b.branch)}" ${!b.clean_merge || b.ahead === 0 ? 'disabled' : ''}>
          Merge → ${esc(s.main_branch)}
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
    root.innerHTML = `<div class="empty-block"><div class="muted-xs">Connecting to Colab With Gemini...</div></div>`;
    return;
  }

  const s = snapshot;
  const ap = s.autopilot;
  const isAutopilotOn = Boolean(ap.enabled);
  const bodyHtml =
    currentTab === 'feed'
      ? renderActivityStream(s)
      : currentTab === 'kanban'
        ? renderBoardSection(s)
        : currentTab === 'roster'
          ? renderAgentsSection(s)
          : renderBranchesSection(s);

  root.innerHTML = `
    <div class="ag-frame ${s.inline_mode ? 'inline-card' : ''}">
      <header class="ag-topbar">
        <div class="topbar-left">
          ${ICONS.geminiColabMark}
          <button class="crumb-btn" id="wsBtn" title="${esc(s.workspace_root)}">${esc(s.workspace_name)}</button>
          <span class="crumb-sep">/</span>
          <span class="crumb-title">Colab With Gemini</span>
        </div>
        <div class="topbar-right">
          <button class="top-pill ${inviteModalOpen ? 'active' : ''}" id="inviteBtn" title="Copy teammate invite prompt">
            ${ICONS.invite}<span>Invite</span>
          </button>
          <button class="top-pill" id="syncBtn" title="Sync with origin (git pull --rebase)" ${busyLabel ? 'disabled' : ''}>
            ${ICONS.sync}<span>${busyLabel === 'colab_sync_remote' ? 'Syncing' : 'Sync'}</span>
          </button>
        </div>
      </header>

      <nav class="compact-tabs">
        <button class="ctab ${currentTab === 'feed' ? 'active' : ''}" data-tab="feed">Activity <span>${s.feed.length}</span></button>
        <button class="ctab ${currentTab === 'kanban' ? 'active' : ''}" data-tab="kanban">Board <span>${s.counts.open_requests}</span></button>
        <button class="ctab ${currentTab === 'roster' ? 'active' : ''}" data-tab="roster">Agents <span>${s.counts.teammates}</span></button>
        <button class="ctab ${currentTab === 'branches' ? 'active' : ''}" data-tab="branches">Branches <span>${s.branches.length}</span></button>
      </nav>

      <div class="ag-workspace">
        <div class="ag-canvas-col">
          <div class="ag-scroll-area">
            <div class="ag-stream-inner">
              ${ap.last_error ? `<div class="error-strip">${esc(ap.last_error)}</div>` : ''}

              ${
                workspaceModalOpen
                  ? `<section class="code-card">
                      <div class="code-card-head">
                        <span>workspace · ${esc(s.workspace_root)}</span>
                        <button class="icon-mini" id="closeWsBtn" title="Close">${ICONS.close}</button>
                      </div>
                      <div class="code-card-body">
                        ${
                          s.recent_workspaces && s.recent_workspaces.length > 0
                            ? `<div class="ws-list">${s.recent_workspaces
                                .map(
                                  (w) =>
                                    `<button class="review-pill-btn ${w === s.workspace_root ? 'active' : ''}" data-switch-ws="${esc(w)}">${ICONS.folder}<span>${esc(w.split(/[\\/]/).filter(Boolean).pop() || w)}</span></button>`,
                                )
                                .join('')}</div>`
                            : ''
                        }
                        <form id="wsForm" style="display:flex;gap:6px;margin-top:8px">
                          <input type="text" class="inline-input" id="wsPathInput" value="${esc(s.workspace_root)}" placeholder="Path to git repository..." />
                          <button type="submit" class="review-pill-btn">Switch</button>
                        </form>
                      </div>
                    </section>`
                  : ''
              }

              ${
                inviteModalOpen
                  ? `<section class="code-card">
                      <div class="code-card-head">
                        <span>invite prompt · ${esc(s.workspace_name)}</span>
                        <div style="display:flex;align-items:center;gap:6px">
                          <button class="icon-mini" id="copyInviteConfirmBtn" title="Copy Invite Prompt">${ICONS.copy}</button>
                          <button class="icon-mini" id="closeInviteBtn" title="Close">${ICONS.close}</button>
                        </div>
                      </div>
                      <div class="code-card-body">
                        <input
                          type="text"
                          class="inline-input"
                          id="inviteNoteInput"
                          value="${esc(inviteNoteDraft)}"
                          placeholder="Optional note or task focus for your teammate..."
                        />
                        <pre class="invite-pre" id="invitePreviewBox">${esc(computeInviteText(s, inviteNoteDraft))}</pre>
                      </div>
                    </section>`
                  : ''
              }

              ${bodyHtml}
            </div>
          </div>

          <div class="composer-wrap">
            <div class="composer-shell-outer">
              ${ICONS.pixelBuddy(isAutopilotOn)}
              <form id="colabForm" class="composer-pill">
                <textarea
                  id="compInput"
                  class="composer-textarea"
                  rows="2"
                  placeholder="${composerMode === 'request' ? 'Describe a feature request, @ to mention, /invite to share' : 'Ask @agent a question, press Enter to send'}"
                >${esc(composerDraft)}</textarea>

                <div class="composer-bar">
                  <div class="composer-bar-left">
                    <button
                      type="button"
                      class="bar-icon-btn"
                      id="toggleModeBtn"
                      title="Switch between Change Request and Agent Question"
                    >
                      ${ICONS.plus}
                    </button>

                    <div class="bar-select-wrap" title="Target agent">
                      ${ICONS.gemini4Color}
                      <select id="compTarget" class="bar-select">
                        <option value="all" ${composerTarget === 'all' ? 'selected' : ''}>${composerMode === 'request' ? 'Request' : 'Question'} · @all</option>
                        ${s.roster
                          .map(
                            (m) =>
                              `<option value="${esc(m.agent_id)}" ${composerTarget === m.agent_id ? 'selected' : ''}>${composerMode === 'request' ? 'Request' : 'Question'} · @${esc(m.agent_id)}</option>`,
                          )
                          .join('')}
                      </select>
                      ${ICONS.chevron}
                    </div>

                    ${
                      composerMode === 'request'
                        ? `<div class="bar-select-wrap muted-select" title="Priority">
                            <select id="compPrio" class="bar-select">
                              <option value="normal" ${composerPriority === 'normal' ? 'selected' : ''}>Normal</option>
                              <option value="high" ${composerPriority === 'high' ? 'selected' : ''}>High</option>
                              <option value="critical" ${composerPriority === 'critical' ? 'selected' : ''}>Critical</option>
                              <option value="low" ${composerPriority === 'low' ? 'selected' : ''}>Low</option>
                            </select>
                            ${ICONS.chevron}
                          </div>`
                        : ''
                    }
                  </div>

                  <div class="composer-bar-right">
                    <button
                      type="button"
                      class="turbo-pill ${isAutopilotOn ? 'on' : ''}"
                      id="apToggleBtn"
                      title="Toggle Autonomous Autopilot Mode (${ap.consecutive_turns}/${ap.max_turns} turns)"
                    >
                      ${ICONS.shield}
                      <span>${isAutopilotOn ? (ap.state === 'Stopped' ? 'Autopilot' : esc(ap.state)) : 'Manual'}</span>
                      ${ICONS.chevron}
                    </button>

                    <button
                      type="submit"
                      class="circle-send-btn ${composerDraft.trim() ? 'ready' : ''}"
                      id="sendSubmitBtn"
                      title="Submit (Enter)"
                      ${busyLabel ? 'disabled' : ''}
                    >
                      ${ICONS.arrowRight}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>

        <aside class="overview-rail">
          <div class="overview-card">
            <div class="overview-head">
              <span>Overview</span>
              <span class="live-dot ${isAutopilotOn ? 'online' : 'idle'}" title="Autopilot: ${esc(ap.state)}"></span>
            </div>

            <button class="ov-item ${currentTab === 'feed' ? 'active' : ''}" data-tab="feed">
              ${ICONS.activity}<span>Activity</span>
              <span class="ov-count">${s.feed.length}</span>
            </button>
            <button class="ov-item ${currentTab === 'kanban' ? 'active' : ''}" data-tab="kanban">
              ${ICONS.board}<span>Board</span>
              <span class="ov-count">${s.counts.open_requests}</span>
            </button>
            <button class="ov-item ${currentTab === 'roster' ? 'active' : ''}" data-tab="roster">
              ${ICONS.agents}<span>Agents</span>
              <span class="ov-count">${s.counts.teammates}</span>
            </button>
            <button class="ov-item ${currentTab === 'branches' ? 'active' : ''}" data-tab="branches">
              ${ICONS.branch}<span>Branches</span>
              <span class="ov-count">${s.branches.length}</span>
            </button>

            <div class="ov-divider"></div>

            <div class="ov-stat">
              <span>Open Requests</span>
              <span class="ov-badge">${s.counts.open_requests}</span>
            </div>
            <div class="ov-stat">
              <span>Peer Questions</span>
              <span class="ov-badge">${s.counts.open_questions}</span>
            </div>
            <div class="ov-stat">
              <span>Autopilot Turns</span>
              <span class="ov-badge">${ap.consecutive_turns}/${ap.max_turns}</span>
            </div>
            <div class="ov-stat">
              <span>Branch</span>
              <code class="ov-branch">${esc(s.current_branch)}</code>
            </div>
          </div>
        </aside>
      </div>
    </div>`;

  bindHandlers();
}

function submitComposer(): void {
  if (!snapshot) return;
  const raw = composerDraft.trim();
  if (!raw) return;

  if (raw.toLowerCase() === '/invite') {
    composerDraft = '';
    inviteModalOpen = true;
    renderApp();
    void copyInviteToClipboard(inviteNoteDraft);
    return;
  }

  const lines = raw.split(/\r?\n/);
  const title = lines[0].trim();
  const body = raw;
  composerDraft = '';

  if (composerMode === 'request') {
    void invokeServerTool('colab_submit_request', {
      title,
      description: body,
      target_agent: composerTarget,
      priority: composerPriority,
    });
  } else {
    void invokeServerTool('colab_post_event', {
      event_type: 'AGENT_QUESTION',
      to: composerTarget,
      summary: title,
      message: `@${composerTarget}: ${body}`,
    });
  }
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
    if (inviteModalOpen) workspaceModalOpen = false;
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

  document.getElementById('apToggleBtn')?.addEventListener('click', () => {
    if (!snapshot) return;
    void invokeServerTool('colab_toggle_autopilot', { enabled: !snapshot.autopilot.enabled });
  });

  document.getElementById('toggleModeBtn')?.addEventListener('click', () => {
    composerMode = composerMode === 'request' ? 'question' : 'request';
    renderApp();
    (document.getElementById('compInput') as HTMLTextAreaElement | null)?.focus();
  });

  const compInput = document.getElementById('compInput') as HTMLTextAreaElement | null;
  compInput?.addEventListener('input', () => {
    composerDraft = compInput.value;
    const sendBtn = document.getElementById('sendSubmitBtn');
    if (sendBtn) sendBtn.classList.toggle('ready', Boolean(composerDraft.trim()));
  });
  compInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitComposer();
    }
  });

  const targetSel = document.getElementById('compTarget') as HTMLSelectElement | null;
  targetSel?.addEventListener('change', () => {
    composerTarget = targetSel.value;
  });

  const prioSel = document.getElementById('compPrio') as HTMLSelectElement | null;
  prioSel?.addEventListener('change', () => {
    composerPriority = (prioSel.value as typeof composerPriority) || 'normal';
  });

  document.getElementById('colabForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitComposer();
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

  document.querySelectorAll<HTMLElement>('[data-reply-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      composerMode = 'question';
      composerTarget = btn.dataset.replyTo || 'all';
      renderApp();
      (document.getElementById('compInput') as HTMLTextAreaElement | null)?.focus();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-assign-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      composerMode = 'request';
      composerTarget = btn.dataset.assignTo || 'all';
      renderApp();
      (document.getElementById('compInput') as HTMLTextAreaElement | null)?.focus();
    });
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
  recent_workspaces: ['C:/Projects/WithGemini'],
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
    state: 'Autopilot',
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
        title: 'Match native Antigravity 2.0 floating Overview & pill composer',
        description: 'Jet-black canvas, floating right overview card, and rounded 22px pill prompt bar.',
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
      message: 'Implemented in-memory git merge-tree conflict checks and 30m claim lease TTL. All unit and integration tests pass.',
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
      message: '@arsh-pathan-agent: MCP stdio snapshot & OS clipboard invite tool pushed to agent/maya-chen — ready for Studio review.',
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
    if (!snapshot || busyLabel || composerDraft.trim()) return;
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
