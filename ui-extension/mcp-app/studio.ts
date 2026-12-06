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

interface ModelEntry {
  id: string;
  name: string;
  tier: string;
  label: string;
  group: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  model_label?: string;
  mode?: string;
  duration_seconds?: number;
  is_error?: boolean;
  mentions?: string[];
  broadcast_to?: string | null;
  timestamp_ms: number;
  created_at: string;
}

interface ChatState {
  conversation_id: string | null;
  selected_model: string;
  execution_mode: 'turbo' | 'auto' | 'accept-edits' | 'plan';
  messages: ChatMessage[];
}

interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

interface DoctorReport {
  ok?: boolean;
  status?: string;
  repo_root?: string;
  warnings: string[];
  recommendations?: string[];
  checks: DoctorCheck[];
}

interface StudioSnapshot {
  workspace_root: string;
  workspace_name: string;
  is_git_repo?: boolean;
  mesh_initialized?: boolean;
  has_origin?: boolean;
  setup_warnings?: string[];
  doctor?: DoctorReport | null;
  recent_workspaces?: string[];
  origin_url?: string;
  invite_prompt?: string;
  git_user: string;
  agent_id: string;
  persona: Persona;
  current_branch: string;
  main_branch: string;
  recommended_branch: string;
  active_tab: string;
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
  models?: ModelEntry[];
  chat?: ChatState;
}

const EXECUTION_MODE_OPTIONS: Array<{
  id: 'turbo' | 'auto' | 'accept-edits' | 'plan';
  label: string;
  desc: string;
}> = [
  { id: 'turbo', label: 'Turbo', desc: 'Fast execution with automatic command approval' },
  { id: 'auto', label: 'Auto', desc: 'Balanced autonomous planning and execution' },
  { id: 'accept-edits', label: 'Accept Edits', desc: 'Auto-approve file edits, confirm commands' },
  { id: 'plan', label: 'Plan', desc: 'Design and verify plan before editing files' },
];

const app = new App({ name: 'Colab With Gemini', version: '2.0.0' }, {});

let snapshot: StudioSnapshot | null = null;
let rightPanelOpen = true;
let rightTab: 'agents' | 'tasks' | 'branches' = 'agents';
let selectedModel = 'gemini-4-hydrogen-high';
let selectedExecMode: 'turbo' | 'auto' | 'accept-edits' | 'plan' = 'turbo';
let openPopover: null | 'plus' | 'model' | 'mode' | 'mention' | 'slash' = null;
let chatDraft = '';
let sendingChat = false;
let pendingUserMessage: string | null = null;

// Right panel inline Change Request / Question drawer state
let taskFormOpen = false;
let taskFormKind: 'request' | 'question' = 'request';
let taskFormTarget = 'all';
let taskFormPriority: 'normal' | 'high' | 'critical' | 'low' = 'normal';
let taskFormTitle = '';
let taskFormDesc = '';

let inviteModalOpen = false;
let workspaceModalOpen = false;
let inviteNoteDraft = '';
let replyingQuestionId: string | null = null;
let replyDraft = '';
let busyLabel: string | null = null;
let canSendMessage = false;
let canUpdateContext = false;
let forceSidePanePreview = false;
let toastTimer: number | undefined;
let lastErrorBanner: string | null = null;
let doctorReport: DoctorReport | null = null;

function isNormalChatSidePane(): boolean {
  return canSendMessage || forceSidePanePreview || Boolean(snapshot?.inline_mode);
}

const ICONS = {
  gemini4Color: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
  colabBrandMark: (size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 256 256" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="cbP-${size}" x1="36" y1="36" x2="174" y2="178" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#A8C7FA"/>
        <stop offset="45%" stop-color="#4285F4"/>
        <stop offset="100%" stop-color="#1D4ED8"/>
      </linearGradient>
      <linearGradient id="cbS-${size}" x1="128" y1="120" x2="220" y2="218" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#7DD3FC"/>
        <stop offset="55%" stop-color="#38BDF8"/>
        <stop offset="100%" stop-color="#2563EB"/>
      </linearGradient>
      <mask id="cbMask-${size}">
        <rect x="0" y="0" width="256" height="256" fill="white"/>
        <path d="M174 108 C174 142 150 168 114 168 C150 168 174 194 174 228 C174 194 198 168 234 168 C198 168 174 142 174 108 Z" fill="black"/>
      </mask>
    </defs>
    <path d="M104 30 C104 75 75 106 28 106 C75 106 104 137 104 182 C104 137 133 106 180 106 C133 106 104 75 104 30 Z" fill="url(#cbP-${size})" mask="url(#cbMask-${size})"/>
    <path d="M174 118 C174 146 156 168 126 168 C156 168 174 190 174 218 C174 190 192 168 222 168 C192 168 174 146 174 118 Z" fill="url(#cbS-${size})"/>
  </svg>`,
  agents: `<svg class="icon" viewBox="0 0 16 16"><circle cx="6" cy="5.5" r="2.2"/><path d="M2 13c0-2 1.8-3.3 4-3.3s4 1.3 4 3.3"/><circle cx="11.4" cy="6.2" r="1.6"/><path d="M10.5 9.8c1.7.2 3.1 1.2 3.4 3.2"/></svg>`,
  invite: `<svg class="icon" viewBox="0 0 16 16"><path d="M6.5 7.5a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6ZM2.2 13.4c0-2 1.9-3.5 4.3-3.5s4.3 1.5 4.3 3.5M12.5 5.5v4M10.5 7.5h4"/></svg>`,
  sync: `<svg class="icon" viewBox="0 0 16 16"><path d="M13.3 8a5.3 5.3 0 0 1-9.1 3.7M2.7 8a5.3 5.3 0 0 1 9.1-3.7M12 2.4v2.3H9.7M4 13.6v-2.3h2.3"/></svg>`,
  copy: `<svg class="icon" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7"/></svg>`,
  shield: `<svg class="icon" viewBox="0 0 16 16"><path d="M8 2.2 3.2 4.2v3.6c0 3 2 5.2 4.8 6 2.8-.8 4.8-3 4.8-6V4.2L8 2.2Z"/><path d="M8 5.5v3M8 10.6h.01"/></svg>`,
  plus: `<svg class="icon" viewBox="0 0 16 16"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>`,
  arrowRight: `<svg class="icon" viewBox="0 0 16 16"><path d="M3.5 8h9M8.8 4.2 12.5 8l-3.7 3.8"/></svg>`,
  play: `<svg class="icon" viewBox="0 0 16 16"><path d="M4.6 3.3 12.2 8l-7.6 4.7V3.3Z"/></svg>`,
  close: `<svg class="icon" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  folder: `<svg class="icon" viewBox="0 0 16 16"><path d="M2.2 4.2A1.2 1.2 0 0 1 3.4 3h2.9l1.3 1.4h5a1.2 1.2 0 0 1 1.2 1.2v6.2a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.2Z"/></svg>`,
  chevron: `<svg class="icon icon-xs" viewBox="0 0 16 16"><path d="M4.5 6.2 8 9.8l3.5-3.6"/></svg>`,
  check: `<svg class="icon" viewBox="0 0 16 16"><path d="M3.2 8.4 6.5 11.7 13 4.8"/></svg>`,
  share: `<svg class="icon" viewBox="0 0 16 16"><path d="M10.5 3.5 13.5 6.5 10.5 9.5"/><path d="M13.2 6.5H6.8A3.3 3.3 0 0 0 3.5 9.8v2.7"/></svg>`,
  pin: `<svg class="icon" viewBox="0 0 16 16"><path d="M9.5 2.5 13.5 6.5 12 8l-1.5-.5-3 3 .5 1.5L6.5 13.5 4.2 11.2 2 13.5M4.8 10.6 2.5 8.3 4 6.8l1.5.5 3-3L8 2.8 9.5 2.5"/></svg>`,
};

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeRightTab(tab?: string): 'agents' | 'tasks' | 'branches' {
  if (tab === 'tasks' || tab === 'kanban') return 'tasks';
  if (tab === 'branches') return 'branches';
  return 'agents';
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

function stripMarkdown(raw: string): string {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function highlightMentions(text: string): string {
  return esc(text).replace(/(^|\s)(@[a-zA-Z0-9_-]+)/g, '$1<span class="mention-tag">$2</span>');
}

function formatInlineMarkdown(raw: string): string {
  let out = esc(raw);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/(^|\s)(@[a-zA-Z0-9_-]+)/g, '$1<span class="mention-tag">$2</span>');
  return out;
}

function renderMarkdown(md: string): string {
  const chunks = String(md || '').split(/```([^\n]*)\n([\s\S]*?)```/g);
  const parts: string[] = [];

  for (let i = 0; i < chunks.length; i++) {
    if (i % 3 === 1) {
      const lang = chunks[i].trim() || 'code';
      const codeBody = chunks[i + 1] ?? '';
      i += 1;
      parts.push(`
        <div class="md-code-block">
          <div class="md-code-head">
            <span>${esc(lang)}</span>
            <button type="button" class="footer-icon-btn" data-copy-text="${esc(codeBody)}">${ICONS.copy}<span>Copy</span></button>
          </div>
          <pre class="md-code-pre">${esc(codeBody.replace(/\n$/, ''))}</pre>
        </div>`);
      continue;
    }

    const lines = chunks[i].split(/\r?\n/);
    let listType: 'ul' | 'ol' | null = null;
    let para: string[] = [];

    const flushPara = () => {
      if (para.length > 0) {
        parts.push(`<p>${formatInlineMarkdown(para.join(' '))}</p>`);
        para = [];
      }
    };
    const closeList = () => {
      if (listType) {
        parts.push(`</${listType}>`);
        listType = null;
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        closeList();
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        flushPara();
        closeList();
        const lvl = hMatch[1].length;
        parts.push(`<h${lvl}>${formatInlineMarkdown(hMatch[2])}</h${lvl}>`);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
      if (ulMatch) {
        flushPara();
        if (listType !== 'ul') {
          closeList();
          listType = 'ul';
          parts.push('<ul>');
        }
        parts.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        flushPara();
        if (listType !== 'ol') {
          closeList();
          listType = 'ol';
          parts.push('<ol>');
        }
        parts.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`);
        continue;
      }
      closeList();
      para.push(trimmed);
    }
    flushPara();
    closeList();
  }

  return parts.join('') || `<p>${esc(md)}</p>`;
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

async function copyTextSafe(text: string, toastLabel = 'Copied to clipboard'): Promise<void> {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    // Fallback below
  }
  if (!ok) {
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
  showToast(toastLabel);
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

async function copyInviteToClipboard(note = ''): Promise<void> {
  if (!snapshot) return;
  const text = computeInviteText(snapshot, note);
  await copyTextSafe(text, 'Invite prompt copied to clipboard');
  if (!window.location.search.includes('demo=1')) {
    await invokeServerTool('colab_copy_invite', { note });
  }
}

function syncLocalChatPrefsFromSnapshot(sc: StudioSnapshot): void {
  if (sc.chat?.selected_model && !openPopover) {
    selectedModel = sc.chat.selected_model;
  }
  if (sc.chat?.execution_mode && !openPopover) {
    selectedExecMode = sc.chat.execution_mode;
  }
}

async function invokeServerTool(name: string, args: Record<string, unknown> = {}): Promise<void> {
  if (!snapshot) return;
  if (window.location.search.includes('demo=1') && name === 'colab_get_snapshot' && args.action === 'run_doctor') {
    doctorReport = {
      status: 'ok',
      warnings: [],
      checks: [
        { name: 'is_git_repo', ok: true, detail: snapshot.workspace_root },
        { name: 'git_user_name', ok: true, detail: `Configured as '${snapshot.git_user}'` },
        { name: 'agent_branch', ok: true, detail: `On isolated branch '${snapshot.current_branch}'` },
        { name: 'mesh_initialized', ok: true, detail: '.antigravity-mesh/ present' },
      ],
    };
    lastErrorBanner = null;
    showToast('All health checks passed.');
    renderApp();
    return;
  }
  busyLabel = name;
  renderApp();
  try {
    const res = await app.callServerTool({
      name,
      arguments: { workspace: snapshot.workspace_root, ...args },
    });
    busyLabel = null;
    const typedRes = res as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string }>;
      structuredContent?: StudioSnapshot;
    };
    const sc = typedRes?.structuredContent;
    const textMsg = typedRes?.content?.[0]?.text || '';
    if (typedRes?.isError) {
      lastErrorBanner = sc?.toast || textMsg || `Action '${name}' failed.`;
    } else {
      lastErrorBanner = null;
    }
    if (sc) {
      snapshot = sc;
      if (sc.doctor) doctorReport = sc.doctor;
      syncLocalChatPrefsFromSnapshot(sc);
      if (sc.toast) showToast(sc.toast.replace(/^[✓⚠]\s*/, ''));
    }
    renderApp();
  } catch (err) {
    busyLabel = null;
    const msg = err instanceof Error ? err.message : String(err);
    lastErrorBanner = msg;
    showToast(`Action failed: ${msg}`);
    renderApp();
  }
}

async function sendChatTurn(rawText: string, explicitBroadcastTo?: string): Promise<void> {
  if (!snapshot || sendingChat) return;
  const message = rawText.trim();
  if (!message) return;

  if (message.toLowerCase() === '/new') {
    chatDraft = '';
    openPopover = null;
    await startNewChat();
    return;
  }
  if (message.toLowerCase() === '/invite') {
    chatDraft = '';
    openPopover = null;
    inviteModalOpen = true;
    renderApp();
    void copyInviteToClipboard(inviteNoteDraft);
    return;
  }
  if (message.toLowerCase() === '/sync') {
    chatDraft = '';
    openPopover = null;
    void invokeServerTool('colab_sync_remote');
    return;
  }

  chatDraft = '';
  openPopover = null;
  sendingChat = true;
  pendingUserMessage = message;
  renderApp();
  scrollChatToBottom();

  if (window.location.search.includes('demo=1')) {
    window.setTimeout(() => {
      if (!snapshot) return;
      const models = snapshot.models || [];
      const meta = models.find((m) => m.id === selectedModel);
      const msgs = snapshot.chat?.messages || [];
      msgs.push(
        {
          id: `u-${Date.now()}`,
          role: 'user',
          content: message,
          model: selectedModel,
          mode: selectedExecMode,
          timestamp_ms: Date.now(),
          created_at: '',
        },
        {
          id: `a-${Date.now() + 1}`,
          role: 'assistant',
          content: `Handled in demo preview using **${meta?.label || selectedModel}** (${selectedExecMode} mode).\n\nWhen connected inside Google Antigravity, your prompt runs directly through the selected Antigravity model and keeps any mentioned \`@teammate-agent\` synced over \`.antigravity-mesh/\`.`,
          model: selectedModel,
          model_label: meta?.label || selectedModel,
          mode: selectedExecMode,
          duration_seconds: 1.4,
          timestamp_ms: Date.now() + 1,
          created_at: '',
        },
      );
      snapshot.chat = {
        conversation_id: 'demo-conv-1',
        selected_model: selectedModel,
        execution_mode: selectedExecMode,
        messages: msgs,
      };
      sendingChat = false;
      pendingUserMessage = null;
      renderApp();
      scrollChatToBottom();
    }, 550);
    return;
  }

  try {
    const res = await app.callServerTool({
      name: 'colab_chat_send',
      arguments: {
        workspace: snapshot.workspace_root,
        message,
        model: selectedModel,
        execution_mode: selectedExecMode,
        ...(explicitBroadcastTo ? { broadcast_to: explicitBroadcastTo } : {}),
      },
    });
    sendingChat = false;
    pendingUserMessage = null;
    const typedRes = res as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string }>;
      structuredContent?: StudioSnapshot;
    };
    const sc = typedRes?.structuredContent;
    if (typedRes?.isError) {
      lastErrorBanner = sc?.toast || typedRes?.content?.[0]?.text || 'Chat turn failed.';
    } else {
      lastErrorBanner = null;
    }
    if (sc) {
      snapshot = sc;
      if (sc.doctor) doctorReport = sc.doctor;
      syncLocalChatPrefsFromSnapshot(sc);
      if (sc.toast) showToast(sc.toast.replace(/^[✓⚠]\s*/, ''));
    }
    renderApp();
    scrollChatToBottom();
  } catch (err) {
    sendingChat = false;
    pendingUserMessage = null;
    const msg = err instanceof Error ? err.message : String(err);
    lastErrorBanner = msg;
    showToast(`Chat failed: ${msg}`);
    renderApp();
  }
}

async function startNewChat(): Promise<void> {
  if (!snapshot) return;
  openPopover = null;
  if (window.location.search.includes('demo=1')) {
    snapshot.chat = {
      conversation_id: null,
      selected_model: selectedModel,
      execution_mode: selectedExecMode,
      messages: [],
    };
    renderApp();
    return;
  }
  await invokeServerTool('colab_new_chat', {
    model: selectedModel,
    execution_mode: selectedExecMode,
  });
}

function scrollChatToBottom(): void {
  const scroller = document.getElementById('chatScroller');
  if (scroller) {
    scroller.scrollTop = scroller.scrollHeight;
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

async function sendToNativeChat(promptText: string): Promise<void> {
  if (window.location.search.includes('demo=1')) {
    showToast('Sent to normal Antigravity chat');
    return;
  }
  if (!canSendMessage) {
    await sendChatTurn(promptText);
    return;
  }
  try {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: promptText }],
    });
    showToast('Sent to conversation');
  } catch (err) {
    showToast(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function pinToNativeChat(contextText: string): Promise<void> {
  if (window.location.search.includes('demo=1')) {
    showToast('Pinned to your next prompt');
    return;
  }
  if (!canUpdateContext) {
    showToast('Context pin requires an active conversation');
    return;
  }
  try {
    await app.updateModelContext({
      content: [{ type: 'text', text: contextText }],
    });
    showToast('Pinned to your next prompt');
  } catch (err) {
    showToast(`Attach failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function renderUtilityCards(s: StudioSnapshot): string {
  return `
    ${s.autopilot.last_error ? `<div class="error-strip">${esc(s.autopilot.last_error)}</div>` : ''}
    ${
      workspaceModalOpen
        ? `<section class="code-card">
            <div class="code-card-head">
              <span>workspace · ${esc(s.workspace_root)}</span>
              <button type="button" class="icon-mini" id="closeWsBtn" title="Close">${ICONS.close}</button>
            </div>
            <div class="code-card-body">
              ${
                s.recent_workspaces && s.recent_workspaces.length > 0
                  ? `<div class="ws-list">${s.recent_workspaces
                      .map(
                        (w) =>
                          `<button type="button" class="mini-pill-btn ${w === s.workspace_root ? 'active' : ''}" data-switch-ws="${esc(w)}">${ICONS.folder}<span>${esc(w.split(/[\\/]/).filter(Boolean).pop() || w)}</span></button>`,
                      )
                      .join('')}</div>`
                  : ''
              }
              <form id="wsForm" style="display:flex;gap:6px;margin-top:4px">
                <input type="text" class="inline-input" id="wsPathInput" value="${esc(s.workspace_root)}" placeholder="Path to git repository..." />
                <button type="submit" class="mini-pill-btn">Switch</button>
              </form>
            </div>
          </section>`
        : ''
    }
    ${
      inviteModalOpen
        ? `<section class="code-card">
            <div class="code-card-head">
              <span>invite teammate · ${esc(s.workspace_name)}</span>
              <div style="display:flex;align-items:center;gap:4px">
                <button type="button" class="icon-mini" id="copyInviteConfirmBtn" title="Copy Invite Prompt">${ICONS.copy}</button>
                <button type="button" class="icon-mini" id="closeInviteBtn" title="Close">${ICONS.close}</button>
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
    }`;
}

function renderChatArea(s: StudioSnapshot): string {
  const msgs = s.chat?.messages || [];
  const models = s.models || [];
  const activeModelMeta = models.find((m) => m.id === selectedModel);
  const cardsHtml = renderUtilityCards(s);

  if (msgs.length === 0 && !pendingUserMessage) {
    return `${cardsHtml}
      <div class="chat-empty-hero">
        ${ICONS.colabBrandMark(46)}
        <h1 class="hero-title">Colab With Gemini</h1>
        <div class="hero-sub">
          Connected as <strong>@${esc(s.agent_id)}</strong> on <code>${esc(s.current_branch)}</code> · ${s.counts.teammates} teammate${s.counts.teammates === 1 ? '' : 's'} · ${s.counts.open_requests} open task${s.counts.open_requests === 1 ? '' : 's'}
        </div>
        <div class="hero-prompts">
          <button type="button" class="prompt-chip" data-quick-prompt="Summarize recent teammate activity in .antigravity-mesh/ and suggest what I should work on next.">Summarize teammate activity</button>
          <button type="button" class="prompt-chip" data-quick-prompt="Review all open change requests and propose an execution plan on my branch.">Review open requests</button>
          <button type="button" class="prompt-chip" data-quick-prompt="Inspect the repository structure and run the existing test suite.">Inspect repo & run tests</button>
        </div>
      </div>`;
  }

  const turnsHtml = msgs
    .map((m) => {
      if (m.role === 'user') {
        return `<div class="msg-user-row">
          <div class="msg-user-bubble">${highlightMentions(m.content)}</div>
          <div class="msg-user-meta">
            <span>@${esc(s.agent_id)}</span>
            ${m.broadcast_to ? `<span class="tiny-badge ok">sent to @${esc(m.broadcast_to)}</span>` : ''}
            <span>${esc(formatTime(m.timestamp_ms, m.created_at))}</span>
          </div>
        </div>`;
      }
      const modelLabel = m.model_label || m.model || 'Gemini';
      return `<div class="msg-assistant-row">
        <div class="msg-assistant-head">
          ${ICONS.colabBrandMark(16)}
          <span>${esc(modelLabel)}</span>
          ${m.duration_seconds ? `<span class="muted-xs">${m.duration_seconds}s</span>` : ''}
        </div>
        <div class="msg-assistant-body ${m.is_error ? 'error-text' : ''}">
          ${renderMarkdown(m.content)}
        </div>
        <div class="msg-footer">
          <button type="button" class="footer-icon-btn" data-copy-text="${esc(m.content)}" title="Copy response">${ICONS.copy}<span>Copy</span></button>
          <button type="button" class="footer-icon-btn" data-share-mesh="${esc(m.content.slice(0, 1200))}" title="Broadcast summary to teammates">${ICONS.share}<span>Share to Mesh</span></button>
        </div>
      </div>`;
    })
    .join('');

  const pendingHtml = pendingUserMessage
    ? `<div class="msg-user-row">
        <div class="msg-user-bubble">${highlightMentions(pendingUserMessage)}</div>
      </div>
      <div class="thinking-row">
        <span class="pulse-spark">${ICONS.gemini4Color}</span>
        <span>Thinking with ${esc(activeModelMeta?.label || selectedModel)}...</span>
      </div>`
    : '';

  return `${cardsHtml}<div class="chat-thread">${turnsHtml}${pendingHtml}</div>`;
}

function renderCustomPopovers(s: StudioSnapshot): string {
  if (!openPopover) return '';

  if (openPopover === 'mention') {
    const targets = [
      ...s.roster.map((r) => ({
        handle: r.agent_id,
        subtitle: `${r.persona.title} · ${r.branch}`,
      })),
      { handle: 'all', subtitle: 'Broadcast to all active teammates' },
    ];
    return `<div class="dark-popover wide-popover" data-popover-box>
      <div class="pop-group-label">Mention Teammate Agent</div>
      ${targets
        .map(
          (t) => `<button type="button" class="pop-item" data-insert-mention="${esc(t.handle)}">
            <span class="pop-item-main">
              <span class="pop-item-title">@${esc(t.handle)}</span>
              <span class="pop-item-sub">${esc(t.subtitle)}</span>
            </span>
          </button>`,
        )
        .join('')}
    </div>`;
  }

  if (openPopover === 'slash') {
    const cmds = [
      { id: 'new', title: '/new', sub: 'Start a fresh chat thread' },
      { id: 'request', title: '/request', sub: 'Create a Change Request in the Colab panel' },
      { id: 'question', title: '/question', sub: 'Ask a peer @agent a mesh question' },
      { id: 'invite', title: '/invite', sub: 'Copy teammate invite prompt to clipboard' },
      { id: 'sync', title: '/sync', sub: 'Sync .antigravity-mesh/ with GitHub' },
    ];
    return `<div class="dark-popover wide-popover" data-popover-box>
      <div class="pop-group-label">Actions</div>
      ${cmds
        .map(
          (c) => `<button type="button" class="pop-item" data-slash-action="${c.id}">
            <span class="pop-item-main">
              <span class="pop-item-title"><code>${c.title}</code></span>
              <span class="pop-item-sub">${c.sub}</span>
            </span>
          </button>`,
        )
        .join('')}
    </div>`;
  }

  return '';
}

function renderModelPopover(models: ModelEntry[]): string {
  if (openPopover !== 'model') return '';
  const groups = new Map<string, ModelEntry[]>();
  for (const m of models) {
    const grp = m.group || 'Models';
    if (!groups.has(grp)) groups.set(grp, []);
    groups.get(grp)!.push(m);
  }
  const htmlParts: string[] = [];
  for (const [grp, items] of groups.entries()) {
    htmlParts.push(`<div class="pop-group-label">${esc(grp)}</div>`);
    for (const m of items) {
      const isSel = m.id === selectedModel;
      htmlParts.push(`
        <button type="button" class="pop-item ${isSel ? 'selected' : ''}" data-pick-model="${esc(m.id)}">
          <span class="pop-item-main">
            <span class="pop-item-title">${esc(m.name)}</span>
          </span>
          <span style="display:flex;align-items:center;gap:6px">
            ${m.tier ? `<span class="tier-tag">${esc(m.tier)}</span>` : ''}
            ${isSel ? ICONS.check : ''}
          </span>
        </button>`);
    }
  }
  return `<div class="dark-popover" data-popover-box>${htmlParts.join('')}</div>`;
}

function renderModePopover(): string {
  if (openPopover !== 'mode') return '';
  return `<div class="dark-popover align-right" data-popover-box>
    <div class="pop-group-label">Conversation Mode</div>
    ${EXECUTION_MODE_OPTIONS.map(
      (opt) => `<button type="button" class="pop-item ${selectedExecMode === opt.id ? 'selected' : ''}" data-pick-mode="${opt.id}">
        <span class="pop-item-main">
          <span class="pop-item-title">${esc(opt.label)}</span>
          <span class="pop-item-sub">${esc(opt.desc)}</span>
        </span>
        ${selectedExecMode === opt.id ? ICONS.check : ''}
      </button>`,
    ).join('')}
  </div>`;
}

function renderPlusPopover(): string {
  if (openPopover !== 'plus') return '';
  return `<div class="dark-popover" data-popover-box>
    <div class="pop-group-label">Workspace & Collaboration</div>
    <button type="button" class="pop-item" data-slash-action="new">
      <span class="pop-item-main"><span class="pop-item-title">New Chat</span><span class="pop-item-sub">Clear thread & start fresh</span></span>
    </button>
    <button type="button" class="pop-item" data-slash-action="request">
      <span class="pop-item-main"><span class="pop-item-title">Create Change Request</span><span class="pop-item-sub">Post task to .antigravity-mesh/</span></span>
    </button>
    <button type="button" class="pop-item" data-slash-action="question">
      <span class="pop-item-main"><span class="pop-item-title">Ask Peer Agent</span><span class="pop-item-sub">Send AGENT_QUESTION to a teammate</span></span>
    </button>
    <button type="button" class="pop-item" data-slash-action="invite">
      <span class="pop-item-main"><span class="pop-item-title">Invite Teammate</span><span class="pop-item-sub">Copy onboarding prompt</span></span>
    </button>
    <button type="button" class="pop-item" data-slash-action="workspace">
      <span class="pop-item-main"><span class="pop-item-title">Switch Workspace</span><span class="pop-item-sub">Change active git repository</span></span>
    </button>
  </div>`;
}

function renderRightAgentsTab(s: StudioSnapshot): string {
  const sidePane = isNormalChatSidePane();
  const notGitBanner =
    s.is_git_repo === false
      ? `<div class="mesh-mini-item" style="border-color:rgba(216,181,84,0.35)">
          <div style="font-size:12px;font-weight:600;color:var(--ag-warning)">Git not initialized in ${esc(s.workspace_name)}</div>
          <div class="muted-xs">Multi-agent collaboration needs a Git repo with <code>agent/&lt;user&gt;</code> branches.</div>
          ${
            sidePane
              ? `<button type="button" class="mini-pill-btn" data-run-in-chat="${esc(`Initialize Git in ${s.workspace_root}, create an initial commit on main, and check out branch agent/${s.git_user}.`)}">${ICONS.play}<span>Initialize Git in Chat</span></button>`
              : ''
          }
        </div>`
      : s.mesh_initialized === false
        ? `<div class="mesh-mini-item" style="border-color:rgba(66,133,244,0.35)">
            <div style="font-size:12px;font-weight:600;color:var(--ag-accent)">Enable Colab in ${esc(s.workspace_name)}</div>
            <div class="muted-xs">Create <code>.antigravity-mesh/</code> to share tasks, Q&amp;A, and branches with teammates cleanly.</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="mini-pill-btn active" data-snapshot-action="init_mesh">${ICONS.plus}<span>Enable Colab</span></button>
              ${
                s.current_branch === s.main_branch
                  ? `<button type="button" class="mini-pill-btn" data-snapshot-action="switch_agent_branch">Switch to ${esc(s.recommended_branch)}</button>`
                  : ''
              }
            </div>
          </div>`
        : s.current_branch === s.main_branch
          ? `<div class="mesh-mini-item">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <span class="muted-xs">On <code>${esc(s.main_branch)}</code></span>
                <button type="button" class="mini-pill-btn" data-snapshot-action="switch_agent_branch">Use ${esc(s.recommended_branch)}</button>
              </div>
            </div>`
          : '';

  const rosterHtml = s.roster
    .map((m) => {
      const chatPrompt = m.is_self
        ? `Check my active branch ${m.branch} and summarize any open Colab mesh requests or peer questions for @${m.agent_id}.`
        : `Coordinate with @${m.agent_id} (branch ${m.branch}) on .antigravity-mesh/ and send an AGENT_QUESTION or status update as needed.`;
      const pinCtx = `[Colab Teammate @${m.agent_id} | Persona: ${m.persona.title} | Branch: ${m.branch} | Active: ${m.claimed_count}, Done: ${m.completed_count}]`;
      return `<div class="agent-card">
        <div class="agent-card-top">
          ${renderAvatar(m.agent_id, m.persona)}
          <div class="agent-meta">
            <div class="agent-handle-row">
              <span class="agent-handle-name">@${esc(m.agent_id)}</span>
              ${m.is_self ? '<span class="tiny-badge">you</span>' : ''}
              <span class="live-dot ${esc(m.presence)}" title="${esc(m.presence)}"></span>
            </div>
            <div class="agent-sub">${esc(m.persona.title)} · <code>${esc(m.branch)}</code> · ${m.claimed_count} active · ${m.completed_count} done</div>
          </div>
        </div>
        <div class="agent-actions">
          ${
            sidePane
              ? `<button type="button" class="mini-pill-btn grow" data-run-in-chat="${esc(chatPrompt)}">${ICONS.play}<span>Ask in Chat</span></button>
                 ${canUpdateContext ? `<button type="button" class="mini-pill-btn" data-native-pin="${esc(pinCtx)}" title="Pin to next prompt">${ICONS.pin}</button>` : ''}`
              : `<button type="button" class="mini-pill-btn grow" data-mention-agent="${esc(m.agent_id)}">@Mention in Chat</button>`
          }
          <button type="button" class="mini-pill-btn" data-open-assign="${esc(m.agent_id)}">Assign</button>
        </div>
      </div>`;
    })
    .join('');

  // Show real collaboration items (requests, peer questions/answers, claims, handoffs, completions);
  // filter out noisy self STATUS_UPDATE chatter.
  const meaningfulFeed = s.feed.filter(
    (item) => item.type !== 'STATUS_UPDATE' || item.agent_id !== s.agent_id,
  );
  const recentFeed = meaningfulFeed.slice(-5).reverse();
  const activityHtml =
    recentFeed.length === 0
      ? `<div class="mesh-mini-item">
          <div style="font-size:12px;font-weight:500;color:var(--ag-fg)">No teammate requests or handoffs yet</div>
          <div class="muted-xs">${s.roster.length <= 1 ? 'Invite a teammate or click + Request to create your first shared task.' : 'Waiting for @agent questions, change requests, or code handoffs.'}</div>
        </div>`
      : recentFeed
          .map((item) => {
            const firstFile = item.files_changed && item.files_changed[0];
            const pinCtx = `[Colab ${item.type} ${item.id}] @${item.agent_id} -> @${item.to || 'all'}: ${item.title || item.message || item.summary}`;
            return `<div class="mesh-mini-item">
              <div class="mesh-mini-head">
                <span><strong>@${esc(item.agent_id)}</strong> → @${esc(item.to || 'all')}</span>
                <span>${esc(formatTime(item.timestamp_ms, item.created_at))}</span>
              </div>
              <div class="mesh-mini-msg">${esc(stripMarkdown(item.title || item.message || item.summary))}</div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <span class="tiny-badge">${esc(item.type.replace(/_/g, ' '))}</span>
                <div style="display:flex;gap:4px">
                  ${firstFile ? `<button type="button" class="mini-pill-btn" data-open-file="${esc(firstFile)}">File</button>` : ''}
                  ${sidePane && canUpdateContext ? `<button type="button" class="mini-pill-btn" data-native-pin="${esc(pinCtx)}" title="Pin to next prompt">${ICONS.pin}</button>` : ''}
                  <button type="button" class="mini-pill-btn" data-run-in-chat="${esc(`Review mesh update ${item.id} from @${item.agent_id}: "${item.title || item.message || item.summary}"`)}">Chat</button>
                </div>
              </div>
            </div>`;
          })
          .join('');

  return `
    ${notGitBanner}
    <div class="panel-section-label">
      <span>Connected Teammates</span>
      <span>${s.roster.length}</span>
    </div>
    ${rosterHtml}
    <div class="panel-section-label" style="margin-top:6px">
      <span>Collaboration Feed</span>
      <span>${meaningfulFeed.length}</span>
    </div>
    ${activityHtml}
  `;
}

function renderRightTasksTab(s: StudioSnapshot): string {
  const inlineFormHtml = taskFormOpen
    ? `<form class="panel-inline-form" id="panelTaskForm">
        <div class="chip-row">
          <button type="button" class="chip-pick ${taskFormKind === 'request' ? 'active' : ''}" data-task-kind="request">Change Request</button>
          <button type="button" class="chip-pick ${taskFormKind === 'question' ? 'active' : ''}" data-task-kind="question">Peer Question</button>
        </div>
        <input type="text" class="inline-input" id="taskTitleInp" value="${esc(taskFormTitle)}" placeholder="${taskFormKind === 'request' ? 'Request title...' : 'Question summary...'}" />
        <input type="text" class="inline-input" id="taskDescInp" value="${esc(taskFormDesc)}" placeholder="Details (optional)..." />
        <div class="panel-section-label" style="padding:0">Target Agent</div>
        <div class="chip-row">
          <button type="button" class="chip-pick ${taskFormTarget === 'all' ? 'active' : ''}" data-task-target="all">@all</button>
          ${s.roster
            .map(
              (r) => `<button type="button" class="chip-pick ${taskFormTarget === r.agent_id ? 'active' : ''}" data-task-target="${esc(r.agent_id)}">@${esc(r.git_user)}</button>`,
            )
            .join('')}
        </div>
        ${
          taskFormKind === 'request'
            ? `<div class="chip-row">
                ${(['normal', 'high', 'critical'] as const)
                  .map(
                    (p) => `<button type="button" class="chip-pick ${taskFormPriority === p ? 'active' : ''}" data-task-prio="${p}">${p}</button>`,
                  )
                  .join('')}
              </div>`
            : ''
        }
        <div style="display:flex;gap:6px">
          <button type="submit" class="mini-pill-btn grow active">Post to Mesh</button>
          <button type="button" class="mini-pill-btn" id="cancelTaskFormBtn">Cancel</button>
        </div>
      </form>`
    : '';

  const renderTaskCard = (c: KanbanCard, statusLabel: string) => {
    const prompt = `Claim and implement request ${c.id} ("${c.title}: ${c.description || ''}") on branch ${s.recommended_branch}, run tests, and emit TASK_COMPLETED.`;
    const isClaimedBySelf = statusLabel === 'In Progress' && c.claimed_by === s.agent_id;
    const actionsHtml =
      statusLabel === 'Open'
        ? `<div style="display:flex;gap:4px">
             <button type="button" class="mini-pill-btn" data-task-action="claim_task" data-task-id="${esc(c.id)}">Claim</button>
             <button type="button" class="mini-pill-btn" data-run-in-chat="${esc(prompt)}">${ICONS.play}<span>Run</span></button>
           </div>`
        : isClaimedBySelf
          ? `<div style="display:flex;gap:4px">
               <button type="button" class="mini-pill-btn active" data-task-action="complete_task" data-task-id="${esc(c.id)}">${ICONS.check}<span>Done</span></button>
               <button type="button" class="mini-pill-btn" data-task-action="release_task" data-task-id="${esc(c.id)}">Release</button>
             </div>`
          : '';
    return `<div class="mesh-mini-item">
      <div class="mesh-mini-head">
        <span class="tiny-badge prio-${esc(c.priority)}">${esc(c.priority)}</span>
        <span>@${esc(c.claimed_by || c.author || 'team')}</span>
      </div>
      <div style="font-size:12.5px;font-weight:600;color:var(--ag-fg)">${esc(c.title)}</div>
      ${c.description && c.description !== c.title ? `<div class="mesh-mini-msg">${esc(stripMarkdown(c.description))}</div>` : ''}
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:2px;gap:6px">
        <span class="tiny-badge ${statusLabel === 'Completed' ? 'ok' : ''}">${esc(statusLabel)}</span>
        ${actionsHtml}
      </div>
    </div>`;
  };

  const openQuestions = s.feed.filter((f) => f.type === 'AGENT_QUESTION' && !f.answered);

  return `
    <div style="display:flex;justify-content:space-between;align-items:center">
      <span class="panel-section-label">Shared Queue</span>
      <button type="button" class="mini-pill-btn" id="toggleTaskFormBtn">${ICONS.plus}<span>New Task</span></button>
    </div>
    ${inlineFormHtml}
    ${openQuestions.length > 0 ? `<div class="panel-section-label">Peer Questions (${openQuestions.length})</div>` : ''}
    ${openQuestions
      .map((q) => {
        const isReplying = replyingQuestionId === q.id;
        return `<div class="mesh-mini-item">
          <div class="mesh-mini-head"><span>@${esc(q.agent_id)} → @${esc(q.to)}</span><span class="tiny-badge warn">question</span></div>
          <div class="mesh-mini-msg">${esc(stripMarkdown(q.message || q.summary))}</div>
          ${
            isReplying
              ? `<form class="panel-inline-form" data-reply-form="${esc(q.id)}" data-reply-to-agent="${esc(q.agent_id)}" style="margin-top:4px">
                  <input type="text" class="inline-input" id="replyInput-${esc(q.id)}" value="${esc(replyDraft)}" placeholder="Type reply to @${esc(q.agent_id)}..." />
                  <div style="display:flex;gap:5px">
                    <button type="submit" class="mini-pill-btn grow active">Send Reply</button>
                    <button type="button" class="mini-pill-btn" data-cancel-reply>Cancel</button>
                  </div>
                </form>`
              : `<div style="display:flex;gap:5px;flex-wrap:wrap">
                  <button type="button" class="mini-pill-btn" data-open-reply="${esc(q.id)}">Reply</button>
                  <button type="button" class="mini-pill-btn" data-run-in-chat="${esc(`Answer peer question ${q.id} from @${q.agent_id}: "${q.message}" and emit an AGENT_ANSWER mesh-event.`)}">Answer in Chat</button>
                </div>`
          }
        </div>`;
      })
      .join('')}
    <div class="panel-section-label">Open (${s.kanban.open.length})</div>
    ${s.kanban.open.length === 0 ? `<div class="muted-xs">No open requests</div>` : s.kanban.open.map((c) => renderTaskCard(c, 'Open')).join('')}
    <div class="panel-section-label">In Progress (${s.kanban.claimed.length})</div>
    ${s.kanban.claimed.length === 0 ? `<div class="muted-xs">None in progress</div>` : s.kanban.claimed.map((c) => renderTaskCard(c, 'In Progress')).join('')}
    ${s.kanban.completed.length > 0 ? `<div class="panel-section-label">Completed (${s.kanban.completed.length})</div>${s.kanban.completed.slice(-4).reverse().map((c) => renderTaskCard(c, 'Completed')).join('')}` : ''}
  `;
}

function renderRightBranchesTab(s: StudioSnapshot): string {
  const mainNudge =
    s.is_git_repo && s.current_branch === s.main_branch
      ? `<div class="mesh-mini-item" style="border-color:rgba(216,181,84,0.3)">
          <div style="font-size:12px;font-weight:600;color:var(--ag-fg)">Isolate edits on your branch</div>
          <div class="muted-xs">You are currently on <code>${esc(s.main_branch)}</code>. Switch to <code>${esc(s.recommended_branch)}</code> so teammates stay conflict-free.</div>
          <button type="button" class="mini-pill-btn active" data-snapshot-action="switch_agent_branch">Switch to ${esc(s.recommended_branch)}</button>
        </div>`
      : '';

  if (!s.branches || s.branches.length === 0) {
    return `${mainNudge}<div class="muted-xs" style="padding:20px 8px;text-align:center">
      No active <code>agent/*</code> branches yet. Agents isolate edits on <code>agent/&lt;user&gt;</code> so <code>${esc(s.main_branch)}</code> stays clean.
    </div>`;
  }
  return `
    ${mainNudge}
    <div class="panel-section-label">Isolated Agent Branches</div>
    ${s.branches
      .map(
        (b) => `<div class="agent-card">
          <div class="agent-card-top">
            ${renderAvatar(b.owner, b.persona)}
            <div class="agent-meta">
              <div class="agent-handle-row"><code>${esc(b.branch)}</code></div>
              <div class="agent-sub">+${b.ahead} ahead / -${b.behind} behind ${esc(s.main_branch)}</div>
            </div>
          </div>
          ${
            !b.clean_merge && b.conflicts && b.conflicts.length > 0
              ? `<div class="muted-xs" style="color:var(--ag-error)">Conflicts: ${esc(b.conflicts.slice(0, 3).join(', '))}</div>`
              : ''
          }
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
            ${b.clean_merge ? '<span class="tiny-badge ok">clean merge</span>' : '<span class="tiny-badge err">conflict</span>'}
            <button type="button" class="mini-pill-btn" data-merge-branch="${esc(b.branch)}" ${!b.clean_merge || b.ahead === 0 ? 'disabled' : ''}>
              Merge → ${esc(s.main_branch)}
            </button>
          </div>
        </div>`,
      )
      .join('')}
  `;
}

function renderPanelNotices(s: StudioSnapshot): string {
  const parts: string[] = [];

  if (lastErrorBanner) {
    parts.push(`<div class="mesh-mini-item" style="border-color:rgba(242,139,130,0.45);background:rgba(242,139,130,0.06)">
      <div class="mesh-mini-head">
        <span style="color:var(--ag-error);font-weight:600">Action Error</span>
        <button type="button" class="mini-pill-btn" id="dismissErrorBannerBtn" title="Dismiss error" style="height:20px;padding:0 5px">${ICONS.close}</button>
      </div>
      <div class="muted-xs" style="color:var(--ag-fg);white-space:pre-wrap;word-break:break-word;line-height:1.45">${esc(lastErrorBanner)}</div>
    </div>`);
  } else if (s.setup_warnings && s.setup_warnings.length > 0) {
    parts.push(`<div class="mesh-mini-item" style="border-color:rgba(216,181,84,0.4)">
      <div class="mesh-mini-head">
        <span style="color:var(--ag-warning);font-weight:600">Setup Check (${s.setup_warnings.length})</span>
        <button type="button" class="mini-pill-btn" data-snapshot-action="run_doctor">Run Doctor</button>
      </div>
      ${s.setup_warnings.map((w) => `<div class="muted-xs" style="white-space:pre-wrap;word-break:break-word">${esc(w)}</div>`).join('')}
    </div>`);
  }

  if (doctorReport) {
    const warnCount = (doctorReport.warnings || []).length;
    const isOk = warnCount === 0 && doctorReport.status !== 'warn';
    const checksHtml = (doctorReport.checks || [])
      .map(
        (chk) => `<div style="display:flex;align-items:flex-start;gap:6px;font-size:11px;line-height:1.35">
          <span class="tiny-badge ${chk.ok ? 'ok' : 'warn'}" style="flex:none">${chk.ok ? 'OK' : 'WARN'}</span>
          <span style="color:var(--ag-fg-2);word-break:break-word"><strong>${esc(chk.name)}</strong>: ${esc(chk.detail)}</span>
        </div>`,
      )
      .join('');
    parts.push(`<div class="mesh-mini-item" style="border-color:${isOk ? 'rgba(104,193,121,0.35)' : 'rgba(216,181,84,0.4)'}">
      <div class="mesh-mini-head">
        <span style="font-weight:600;color:var(--ag-fg)">Health Check</span>
        <div style="display:flex;align-items:center;gap:5px">
          <span class="tiny-badge ${isOk ? 'ok' : 'warn'}">${isOk ? 'All Good' : `${warnCount} warn`}</span>
          <button type="button" class="mini-pill-btn" id="dismissDoctorBtn" title="Close diagnostics" style="height:20px;padding:0 5px">${ICONS.close}</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;margin-top:2px">${checksHtml}</div>
    </div>`);
  }

  return parts.join('');
}

function renderApp(): void {
  const root = document.getElementById('app');
  if (!root) return;

  if (!snapshot) {
    root.innerHTML = `<div class="chat-empty-hero"><div class="muted-xs">Connecting to Colab With Gemini...</div></div>`;
    return;
  }

  const s = snapshot;
  const ap = s.autopilot;
  const isAutopilotOn = Boolean(ap.enabled);
  const models = s.models && s.models.length > 0 ? s.models : [{ id: selectedModel, name: selectedModel, tier: '', label: selectedModel, group: 'Models' }];
  const currentModelMeta = models.find((m) => m.id === selectedModel) || models[0];
  const currentModeMeta = EXECUTION_MODE_OPTIONS.find((m) => m.id === selectedExecMode) || EXECUTION_MODE_OPTIONS[0];

  const sidePane = isNormalChatSidePane();
  const rightBody =
    rightTab === 'agents'
      ? renderRightAgentsTab(s)
      : rightTab === 'tasks'
        ? renderRightTasksTab(s)
        : renderRightBranchesTab(s);

  const panelMarkup = `
        <aside class="colab-panel-rail ${sidePane ? 'side-pane-full' : rightPanelOpen ? '' : 'collapsed'}">
          <div class="colab-panel-card">
            <div class="colab-panel-head">
              <div class="panel-title-wrap">
                <span class="live-dot online"></span>
                <span>Colab Agents</span>
              </div>
              <button
                type="button"
                class="ap-switch ${isAutopilotOn ? 'on' : ''}"
                id="apToggleBtn"
                title="Toggle Autonomous Autopilot (${ap.consecutive_turns}/${ap.max_turns} turns)"
              >
                <span>Autopilot: ${isAutopilotOn ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div class="panel-tabs">
              <button type="button" class="panel-tab ${rightTab === 'agents' ? 'active' : ''}" data-right-tab="agents">
                <span>Agents</span><span class="panel-tab-count">${s.roster.length}</span>
              </button>
              <button type="button" class="panel-tab ${rightTab === 'tasks' ? 'active' : ''}" data-right-tab="tasks">
                <span>Tasks</span><span class="panel-tab-count">${s.counts.open_requests}</span>
              </button>
              <button type="button" class="panel-tab ${rightTab === 'branches' ? 'active' : ''}" data-right-tab="branches">
                <span>Branches</span><span class="panel-tab-count">${s.branches.length}</span>
              </button>
            </div>

            <div class="panel-scroll">
              ${renderPanelNotices(s)}
              ${rightBody}
            </div>

            <div class="panel-footer">
              <button type="button" class="mini-pill-btn grow" id="panelInviteBtn">${ICONS.invite}<span>Invite</span></button>
              <button type="button" class="mini-pill-btn" id="panelDoctorBtn" title="Run environment &amp; git health diagnostics">${ICONS.shield}<span>Doctor</span></button>
              <button type="button" class="mini-pill-btn" id="panelNewTaskBtn">${ICONS.plus}<span>Request</span></button>
            </div>
          </div>
        </aside>`;

  if (sidePane) {
    const cardsHtml = renderUtilityCards(s).trim();
    root.innerHTML = `
      <div class="ag-frame side-pane-mode ${s.inline_mode ? 'inline-card' : ''}">
        <header class="ag-topbar">
          <div class="topbar-left">
            ${ICONS.colabBrandMark(17)}
            <button type="button" class="crumb-btn" id="wsBtn" title="Switch workspace (${esc(s.workspace_root)})">${esc(s.workspace_name)} ${ICONS.chevron}</button>
            <span class="branch-chip">${esc(s.current_branch)}</span>
          </div>
          <div class="topbar-right">
            <button type="button" class="top-pill ${inviteModalOpen ? 'active' : ''}" id="inviteBtn" title="Copy teammate invite prompt">
              ${ICONS.invite}<span>Invite</span>
            </button>
            <button type="button" class="top-pill" id="syncBtn" title="Sync .antigravity-mesh/ with origin" ${busyLabel ? 'disabled' : ''}>
              ${ICONS.sync}<span>${busyLabel === 'colab_sync_remote' ? 'Syncing' : 'Sync'}</span>
            </button>
          </div>
        </header>
        ${cardsHtml ? `<div class="side-pane-cards">${cardsHtml}</div>` : ''}
        <div class="ag-workspace">
          ${panelMarkup}
        </div>
      </div>`;
    bindHandlers();
    return;
  }

  root.innerHTML = `
    <div class="ag-frame ${s.inline_mode ? 'inline-card' : ''}">
      <header class="ag-topbar">
        <div class="topbar-left">
          ${ICONS.colabBrandMark(18)}
          <button type="button" class="crumb-btn" id="wsBtn" title="Switch workspace (${esc(s.workspace_root)})">${esc(s.workspace_name)} ${ICONS.chevron}</button>
          <span class="crumb-sep">/</span>
          <span class="crumb-title">Colab With Gemini</span>
          <span class="branch-chip">${esc(s.current_branch)}</span>
        </div>
        <div class="topbar-right">
          <button type="button" class="top-pill" id="newChatBtn" title="Start a new Antigravity chat">
            ${ICONS.plus}<span>New Chat</span>
          </button>
          <button type="button" class="top-pill ${inviteModalOpen ? 'active' : ''}" id="inviteBtn" title="Copy teammate invite prompt">
            ${ICONS.invite}<span>Invite</span>
          </button>
          <button type="button" class="top-pill" id="syncBtn" title="Sync .antigravity-mesh/ with origin" ${busyLabel ? 'disabled' : ''}>
            ${ICONS.sync}<span>${busyLabel === 'colab_sync_remote' ? 'Syncing' : 'Sync'}</span>
          </button>
          <button type="button" class="top-pill ${rightPanelOpen ? 'active' : ''}" id="toggleRightPanelBtn" title="Toggle Colab Agents Panel">
            ${ICONS.agents}<span>Agents ${s.counts.teammates}</span>
          </button>
        </div>
      </header>

      <div class="ag-workspace">
        <main class="ag-chat-col">
          <div class="ag-scroll-area" id="chatScroller">
            <div class="ag-stream-inner">
              ${renderChatArea(s)}
            </div>
          </div>

          <div class="composer-wrap">
            <div class="composer-shell-outer">
              ${renderCustomPopovers(s)}
              <form id="colabChatForm" class="composer-pill">
                <textarea
                  id="chatInput"
                  class="composer-textarea"
                  rows="2"
                  placeholder="Ask anything, @ to mention an agent, / for actions"
                >${esc(chatDraft)}</textarea>

                <div class="composer-bar">
                  <div class="composer-bar-left">
                    <div class="popover-anchor">
                      <button
                        type="button"
                        class="bar-icon-btn ${openPopover === 'plus' ? 'active' : ''}"
                        id="plusMenuBtn"
                        title="Actions & Collaboration"
                      >${ICONS.plus}</button>
                      ${renderPlusPopover()}
                    </div>

                    <div class="popover-anchor">
                      <button
                        type="button"
                        class="trigger-pill ${openPopover === 'model' ? 'active' : ''}"
                        id="modelSelectorBtn"
                        title="Select Model (${esc(currentModelMeta.id)})"
                      >
                        ${ICONS.gemini4Color}
                        <span class="trigger-label">${esc(currentModelMeta.label)}</span>
                        ${ICONS.chevron}
                      </button>
                      ${renderModelPopover(models)}
                    </div>
                  </div>

                  <div class="composer-bar-right">
                    <div class="popover-anchor">
                      <button
                        type="button"
                        class="trigger-pill ${openPopover === 'mode' ? 'active' : ''}"
                        id="modeSelectorBtn"
                        title="Execution Mode"
                      >
                        ${ICONS.shield}
                        <span>${esc(currentModeMeta.label)}</span>
                        ${ICONS.chevron}
                      </button>
                      ${renderModePopover()}
                    </div>

                    <button
                      type="submit"
                      class="circle-send-btn ${chatDraft.trim() ? 'ready' : ''}"
                      id="sendSubmitBtn"
                      title="Send Message (Enter)"
                      ${sendingChat ? 'disabled' : ''}
                    >
                      ${ICONS.arrowRight}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </main>
        ${panelMarkup}
      </div>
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
      void invokeServerTool('colab_get_snapshot', { workspace: ws, tab: rightTab });
    });
  });

  document.getElementById('wsForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = (document.getElementById('wsPathInput') as HTMLInputElement | null)?.value.trim();
    if (!val || !snapshot) return;
    workspaceModalOpen = false;
    snapshot.workspace_root = val;
    void invokeServerTool('colab_get_snapshot', { workspace: val, tab: rightTab });
  });

  document.getElementById('newChatBtn')?.addEventListener('click', () => {
    void startNewChat();
  });

  document.getElementById('syncBtn')?.addEventListener('click', () => {
    void invokeServerTool('colab_sync_remote');
  });

  document.getElementById('toggleRightPanelBtn')?.addEventListener('click', () => {
    rightPanelOpen = !rightPanelOpen;
    renderApp();
  });

  document.getElementById('inviteBtn')?.addEventListener('click', () => {
    inviteModalOpen = !inviteModalOpen;
    if (inviteModalOpen) workspaceModalOpen = false;
    renderApp();
    if (inviteModalOpen) void copyInviteToClipboard(inviteNoteDraft);
  });

  document.getElementById('panelInviteBtn')?.addEventListener('click', () => {
    inviteModalOpen = true;
    workspaceModalOpen = false;
    renderApp();
    void copyInviteToClipboard(inviteNoteDraft);
  });

  document.getElementById('closeInviteBtn')?.addEventListener('click', () => {
    inviteModalOpen = false;
    renderApp();
  });

  const noteInput = document.getElementById('inviteNoteInput') as HTMLInputElement | null;
  noteInput?.addEventListener('input', () => {
    inviteNoteDraft = noteInput.value;
    const preview = document.getElementById('invitePreviewBox');
    if (preview && snapshot) preview.textContent = computeInviteText(snapshot, inviteNoteDraft);
  });

  document.getElementById('copyInviteConfirmBtn')?.addEventListener('click', () => {
    void copyInviteToClipboard(inviteNoteDraft);
  });

  document.getElementById('apToggleBtn')?.addEventListener('click', () => {
    if (!snapshot) return;
    if (window.location.search.includes('demo=1')) {
      snapshot.autopilot.enabled = !snapshot.autopilot.enabled;
      snapshot.autopilot.state = snapshot.autopilot.enabled ? 'Autopilot' : 'Stopped';
      showToast(snapshot.autopilot.enabled ? 'Autopilot Mode enabled.' : 'Autopilot Mode disabled.');
      renderApp();
      return;
    }
    void invokeServerTool('colab_get_snapshot', {
      action: 'toggle_autopilot',
      enabled: !snapshot.autopilot.enabled,
      tab: rightTab,
    });
  });

  // Popover toggles (stopPropagation prevents document click from closing immediately)
  document.getElementById('plusMenuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopover = openPopover === 'plus' ? null : 'plus';
    renderApp();
  });

  document.getElementById('modelSelectorBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopover = openPopover === 'model' ? null : 'model';
    renderApp();
  });

  document.getElementById('modeSelectorBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopover = openPopover === 'mode' ? null : 'mode';
    renderApp();
  });

  document.querySelectorAll<HTMLElement>('[data-popover-box]').forEach((box) => {
    box.addEventListener('click', (e) => e.stopPropagation());
  });

  document.querySelectorAll<HTMLElement>('[data-pick-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pickModel;
      if (id) selectedModel = id;
      openPopover = null;
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-pick-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.pickMode as typeof selectedExecMode | undefined;
      if (m) selectedExecMode = m;
      openPopover = null;
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-insert-mention]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const handle = btn.dataset.insertMention || 'all';
      chatDraft = chatDraft.replace(/@[^\s]*$/, '') + `@${handle} `;
      openPopover = null;
      renderApp();
      const inp = document.getElementById('chatInput') as HTMLTextAreaElement | null;
      inp?.focus();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-slash-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.slashAction;
      openPopover = null;
      if (act === 'new') {
        chatDraft = '';
        void startNewChat();
      } else if (act === 'request' || act === 'question') {
        chatDraft = '';
        rightPanelOpen = true;
        rightTab = 'tasks';
        taskFormOpen = true;
        taskFormKind = act;
        renderApp();
        (document.getElementById('taskTitleInp') as HTMLInputElement | null)?.focus();
      } else if (act === 'invite') {
        chatDraft = '';
        inviteModalOpen = true;
        renderApp();
        void copyInviteToClipboard(inviteNoteDraft);
      } else if (act === 'sync') {
        chatDraft = '';
        void invokeServerTool('colab_sync_remote');
      } else if (act === 'workspace') {
        workspaceModalOpen = true;
        renderApp();
      }
    });
  });

  const chatInput = document.getElementById('chatInput') as HTMLTextAreaElement | null;
  chatInput?.addEventListener('input', () => {
    chatDraft = chatInput.value;
    const sendBtn = document.getElementById('sendSubmitBtn');
    if (sendBtn) sendBtn.classList.toggle('ready', Boolean(chatDraft.trim()));

    const endsWithAt = /(^|\s)@[a-zA-Z0-9_-]*$/.test(chatDraft);
    const startsWithSlash = /^\/[a-zA-Z]*$/.test(chatDraft);
    if (endsWithAt && openPopover !== 'mention') {
      openPopover = 'mention';
      renderApp();
      const restored = document.getElementById('chatInput') as HTMLTextAreaElement | null;
      if (restored) {
        restored.focus();
        restored.selectionStart = restored.selectionEnd = chatDraft.length;
      }
    } else if (startsWithSlash && openPopover !== 'slash') {
      openPopover = 'slash';
      renderApp();
      const restored = document.getElementById('chatInput') as HTMLTextAreaElement | null;
      if (restored) {
        restored.focus();
        restored.selectionStart = restored.selectionEnd = chatDraft.length;
      }
    } else if (!endsWithAt && openPopover === 'mention') {
      openPopover = null;
      renderApp();
    } else if (!startsWithSlash && openPopover === 'slash') {
      openPopover = null;
      renderApp();
    }
  });

  chatInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openPopover) {
      e.preventDefault();
      openPopover = null;
      renderApp();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendChatTurn(chatDraft);
    }
  });

  document.getElementById('colabChatForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    void sendChatTurn(chatDraft);
  });

  document.querySelectorAll<HTMLElement>('[data-quick-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.quickPrompt;
      if (p) void sendChatTurn(p);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-copy-text]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const txt = btn.dataset.copyText;
      if (txt) void copyTextSafe(txt);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-share-mesh]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const txt = btn.dataset.shareMesh;
      if (!txt) return;
      void invokeServerTool('colab_post_event', {
        event_type: 'STATUS_UPDATE',
        to: 'all',
        summary: txt.split(/\r?\n/)[0].slice(0, 160),
        message: txt,
      });
    });
  });

  // Right Panel Handlers
  document.querySelectorAll<HTMLElement>('[data-right-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rightTab = normalizeRightTab(btn.dataset.rightTab);
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-mention-agent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const agent = btn.dataset.mentionAgent;
      if (!agent) return;
      const prefix = chatDraft && !chatDraft.endsWith(' ') ? `${chatDraft} ` : chatDraft;
      chatDraft = `${prefix}@${agent} `;
      renderApp();
      const inp = document.getElementById('chatInput') as HTMLTextAreaElement | null;
      if (inp) {
        inp.focus();
        inp.selectionStart = inp.selectionEnd = chatDraft.length;
      }
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-assign]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const agent = btn.dataset.openAssign || 'all';
      rightPanelOpen = true;
      rightTab = 'tasks';
      taskFormOpen = true;
      taskFormKind = 'request';
      taskFormTarget = agent;
      renderApp();
      (document.getElementById('taskTitleInp') as HTMLInputElement | null)?.focus();
    });
  });

  document.getElementById('panelDoctorBtn')?.addEventListener('click', () => {
    void invokeServerTool('colab_get_snapshot', { action: 'run_doctor', tab: rightTab });
  });

  document.getElementById('dismissErrorBannerBtn')?.addEventListener('click', () => {
    lastErrorBanner = null;
    renderApp();
  });

  document.getElementById('dismissDoctorBtn')?.addEventListener('click', () => {
    doctorReport = null;
    renderApp();
  });

  document.getElementById('panelNewTaskBtn')?.addEventListener('click', () => {
    rightPanelOpen = true;
    rightTab = 'tasks';
    taskFormOpen = true;
    renderApp();
    (document.getElementById('taskTitleInp') as HTMLInputElement | null)?.focus();
  });

  document.getElementById('toggleTaskFormBtn')?.addEventListener('click', () => {
    taskFormOpen = !taskFormOpen;
    renderApp();
  });

  document.getElementById('cancelTaskFormBtn')?.addEventListener('click', () => {
    taskFormOpen = false;
    renderApp();
  });

  document.querySelectorAll<HTMLElement>('[data-task-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      taskFormKind = btn.dataset.taskKind === 'question' ? 'question' : 'request';
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-task-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      taskFormTarget = btn.dataset.taskTarget || 'all';
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-task-prio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      taskFormPriority = (btn.dataset.taskPrio as typeof taskFormPriority) || 'normal';
      renderApp();
    });
  });

  (document.getElementById('taskTitleInp') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    taskFormTitle = (e.target as HTMLInputElement).value;
  });
  (document.getElementById('taskDescInp') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    taskFormDesc = (e.target as HTMLInputElement).value;
  });

  document.getElementById('panelTaskForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = taskFormTitle.trim();
    const desc = taskFormDesc.trim() || title;
    if (!title) return;
    taskFormTitle = '';
    taskFormDesc = '';
    taskFormOpen = false;
    if (taskFormKind === 'request') {
      void invokeServerTool('colab_submit_request', {
        title,
        description: desc,
        target_agent: taskFormTarget,
        priority: taskFormPriority,
      });
    } else {
      void invokeServerTool('colab_post_event', {
        event_type: 'AGENT_QUESTION',
        to: taskFormTarget,
        summary: title,
        message: `@${taskFormTarget}: ${desc}`,
      });
    }
  });

  document.querySelectorAll<HTMLElement>('[data-run-in-chat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prompt = btn.dataset.runInChat;
      if (!prompt) return;
      if (isNormalChatSidePane()) {
        void sendToNativeChat(prompt);
      } else {
        void sendChatTurn(prompt);
      }
    });
  });

  document.querySelectorAll<HTMLElement>('[data-native-pin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ctx = btn.dataset.nativePin;
      if (ctx) void pinToNativeChat(ctx);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.openFile) void openFileInSidePane(btn.dataset.openFile);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-merge-branch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const br = btn.dataset.mergeBranch;
      if (br) void invokeServerTool('colab_merge_branch', { branch: br });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-snapshot-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.snapshotAction;
      if (!action) return;
      void invokeServerTool('colab_get_snapshot', { action, tab: rightTab });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-task-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.taskAction;
      const taskId = btn.dataset.taskId;
      if (!action || !taskId) return;
      void invokeServerTool('colab_get_snapshot', { action, task_id: taskId, tab: 'tasks' });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-reply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingQuestionId = btn.dataset.openReply || null;
      replyDraft = '';
      renderApp();
      if (replyingQuestionId) {
        (document.getElementById(`replyInput-${replyingQuestionId}`) as HTMLInputElement | null)?.focus();
      }
    });
  });

  document.querySelectorAll<HTMLElement>('[data-cancel-reply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingQuestionId = null;
      replyDraft = '';
      renderApp();
    });
  });

  if (replyingQuestionId) {
    const qid = replyingQuestionId;
    const inp = document.getElementById(`replyInput-${qid}`) as HTMLInputElement | null;
    inp?.addEventListener('input', () => {
      replyDraft = inp.value;
    });
    const form = document.querySelector<HTMLFormElement>(`[data-reply-form="${qid}"]`);
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = replyDraft.trim();
      const toAgent = form.dataset.replyToAgent || 'all';
      if (!text) return;
      replyingQuestionId = null;
      replyDraft = '';
      void invokeServerTool('colab_post_event', {
        event_type: 'AGENT_ANSWER',
        to: toAgent,
        question_id: qid,
        summary: text.slice(0, 180),
        message: text,
      });
    });
  }
}

document.addEventListener('click', () => {
  if (openPopover) {
    openPopover = null;
    renderApp();
  }
});

app.ontoolinput = () => {
  renderApp();
};

app.ontoolresult = (result) => {
  const typedRes = result as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: StudioSnapshot;
  };
  const sc = typedRes?.structuredContent;
  if (typedRes?.isError) {
    lastErrorBanner = sc?.toast || typedRes?.content?.[0]?.text || 'Action failed.';
  }
  if (sc) {
    snapshot = sc;
    if (sc.doctor) doctorReport = sc.doctor;
    rightTab = normalizeRightTab(sc.active_tab);
    syncLocalChatPrefsFromSnapshot(sc);
    if (sc.toast) showToast(sc.toast.replace(/^[✓⚠]\s*/, ''));
    renderApp();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

const DEMO_SNAPSHOT: StudioSnapshot = {
  workspace_root: 'C:/Projects/Colab-With-Gemini',
  workspace_name: 'Colab-With-Gemini',
  is_git_repo: true,
  mesh_initialized: true,
  has_origin: true,
  recent_workspaces: ['C:/Projects/Colab-With-Gemini'],
  origin_url: 'https://github.com/Arsh-Pathan/Colab-With-Gemini.git',
  git_user: 'arsh-pathan',
  agent_id: 'arsh-pathan-agent',
  persona: { key: 'sapphire', title: 'Sapphire', role: 'Lead', primary: '#4285F4', accent: '#A8C7FA', glow: 'transparent', glyph: '' },
  current_branch: 'agent/arsh-pathan',
  main_branch: 'main',
  recommended_branch: 'agent/arsh-pathan',
  active_tab: 'agents',
  counts: {
    open_requests: 2,
    active_claims: 1,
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
  models: [
    { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen', tier: 'High', label: 'Gemini 4 Hydrogen (High)', group: 'Gemini 4' },
    { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen', tier: 'XHigh', label: 'Gemini 4 Hydrogen (XHigh)', group: 'Gemini 4' },
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon', tier: 'High', label: 'Gemini 4 Neon (High)', group: 'Gemini 4' },
    { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon', tier: 'Medium', label: 'Gemini 4 Carbon (Medium)', group: 'Gemini 4' },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator', tier: 'Neon', label: 'Orchestrator (Neon)', group: 'Orchestrator' },
    { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5', tier: 'High', label: 'Claude Sonnet 5.5 (High)', group: 'Claude' },
    { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5', tier: 'High', label: 'Claude Opus 5.5 (High)', group: 'Claude' },
  ],
  chat: {
    conversation_id: 'demo-thread-1',
    selected_model: 'gemini-4-hydrogen-high',
    execution_mode: 'turbo',
    messages: [
      {
        id: 'u-1',
        role: 'user',
        content: 'Check what @maya-chen-agent pushed and help me plan the webhook HMAC verifier on my branch.',
        model: 'gemini-4-hydrogen-high',
        mode: 'turbo',
        broadcast_to: 'maya-chen-agent',
        timestamp_ms: Date.now() - 180000,
        created_at: '',
      },
      {
        id: 'a-1',
        role: 'assistant',
        content:
          'I inspected `.antigravity-mesh/` and verified `@maya-chen-agent` handed off the MCP stdio updates on `agent/maya-chen` with all checks passing.\n\n### Recommended Steps\n1. Add constant-time HMAC SHA-256 verification in `plugin/scripts/mesh_sync.py`.\n2. Keep commits isolated on `agent/arsh-pathan` so `main` stays conflict-free.\n\n```python\nimport hmac, hashlib\n\ndef verify_signature(secret: bytes, payload: bytes, header: str) -> bool:\n    expected = "sha256=" + hmac.new(secret, payload, hashlib.sha256).hexdigest()\n    return hmac.compare_digest(expected, header)\n```',
        model: 'gemini-4-hydrogen-high',
        model_label: 'Gemini 4 Hydrogen (High)',
        mode: 'turbo',
        duration_seconds: 2.3,
        timestamp_ms: Date.now() - 170000,
        created_at: '',
      },
    ],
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
      {
        id: 'req-tests',
        title: 'Add unit test for multi-turn chat persistence',
        description: 'Verify conversation_id reuse and @agent broadcast behavior.',
        priority: 'normal',
        author: 'liam-dev',
        persona: { key: 'mint', title: 'Mint', role: 'Infra', primary: '#7AAE66', accent: '#7AAE66', glow: '', glyph: '' },
        created_at: '6m ago',
      },
    ],
    claimed: [
      {
        id: 'req-ui',
        title: 'Antigravity Chat + Colab Agents Panel',
        description: 'Native chat experience with model selector and right agents rail.',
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
      message: 'Implemented in-memory git merge-tree conflict checks and 30m claim lease TTL.',
      files_changed: ['plugin/scripts/mesh_core.py'],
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
      summary: 'MCP stdio chat backend ready on agent/maya-chen.',
      message: '@arsh-pathan-agent: MCP stdio updates pushed to agent/maya-chen.',
      files_changed: ['plugin/scripts/mcp_server.py'],
      tests_passed: true,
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
      summary: 'Should incoming teammates auto-checkout agent/<git_user>?',
      message: '@arsh-pathan-agent: Should the invite prompt create agent/<git_user> automatically?',
      answered: false,
    },
  ],
};

async function boot(): Promise<void> {
  applyDocumentTheme('dark');

  if (window.location.search.includes('demo=1')) {
    snapshot = DEMO_SNAPSHOT;
    syncLocalChatPrefsFromSnapshot(snapshot);
    if (window.location.search.includes('sidepane=1')) {
      forceSidePanePreview = true;
      canSendMessage = true;
      canUpdateContext = true;
    }
    if (window.location.search.includes('modelmenu=1')) {
      openPopover = 'model';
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
  renderApp();

  window.setInterval(async () => {
    if (!snapshot || busyLabel || sendingChat || openPopover || chatDraft.trim() || taskFormOpen) return;
    try {
      const res = await app.callServerTool({
        name: 'colab_get_snapshot',
        arguments: { workspace: snapshot.workspace_root, tab: rightTab },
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
