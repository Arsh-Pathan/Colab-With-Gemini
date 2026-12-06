import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(cp.execFile);
const DEFAULT_CLAIM_TTL_SEC = 1800;

export type AutopilotStateLabel =
  | 'Idle'
  | 'Syncing'
  | 'Agent Thinking'
  | 'Waiting on Peer Agent'
  | 'Paused'
  | 'Stopped';

export interface GeminiPersona {
  key: string;
  title: string;
  role: string;
  primary: string;
  accent: string;
  glow: string;
  glyph: string;
}

const GEMINI_PERSONAS: GeminiPersona[] = [
  { key: 'sapphire', title: 'Sapphire Spark', role: 'Celestial Architect', primary: '#4285F4', accent: '#60A5FA', glow: 'rgba(66,133,244,0.24)', glyph: '✦' },
  { key: 'iris', title: 'Cosmic Iris', role: 'Constellation Weaver', primary: '#9B72CB', accent: '#C084FC', glow: 'rgba(155,114,203,0.24)', glyph: '✧' },
  { key: 'coral', title: 'Coral Nova', role: 'Velocity Pioneer', primary: '#D96570', accent: '#FB7185', glow: 'rgba(217,101,112,0.24)', glyph: '✺' },
  { key: 'mint', title: 'Mint Pulse', role: 'Systems Guardian', primary: '#34A853', accent: '#34D399', glow: 'rgba(52,168,83,0.24)', glyph: '❖' },
  { key: 'solar', title: 'Solar Flare', role: 'Precision Navigator', primary: '#FBBC04', accent: '#FBBF24', glow: 'rgba(251,188,4,0.24)', glyph: '✴' },
  { key: 'cyan', title: 'Cyan Orbit', role: 'Protocol Pathfinder', primary: '#24C1E0', accent: '#38BDF8', glow: 'rgba(36,193,224,0.24)', glyph: '✵' },
];

export function getAgentPersona(identifier: string): GeminiPersona {
  const slug = sanitizeSlug(identifier.replace(/-agent$/i, ''), 'gemini');
  const digest = crypto.createHash('sha256').update(slug, 'utf8').digest();
  return GEMINI_PERSONAS[digest[0] % GEMINI_PERSONAS.length];
}

export interface AutopilotStatus {
  enabled: boolean;
  state: AutopilotStateLabel;
  pid?: number;
  agentId: string;
  branch: string;
  consecutiveTurns: number;
  maxTurns: number;
  consecutiveTestFailures: number;
  maxTestRetries: number;
  activeItemTitle?: string | null;
  lastError?: string | null;
  updatedAt?: string;
}

export interface MeshFeedItem {
  id: string;
  kind: 'request' | 'event' | 'claim';
  type: string;
  author: string;
  agentId: string;
  persona: GeminiPersona;
  to: string;
  branch: string;
  timestampMs: number;
  createdAt: string;
  title?: string;
  summary: string;
  message: string;
  priority?: string;
  status?: 'open' | 'claimed' | 'completed';
  claimedBy?: string;
  answered?: boolean;
  filesChanged?: string[];
  testsPassed?: boolean;
}

export interface RosterMember {
  agentId: string;
  gitUser: string;
  persona: GeminiPersona;
  branch: string;
  presence: 'online' | 'recent' | 'idle';
  claimedCount: number;
  completedCount: number;
  isSelf: boolean;
}

export interface AgentBranchInfo {
  branch: string;
  owner: string;
  persona: GeminiPersona;
  local: boolean;
  remote: boolean;
  sha: string;
  aheadCount: number;
  behindCount: number;
  cleanMerge: boolean;
  conflicts: string[];
  completed: boolean;
  updatedAt: string;
}

export interface MeshSnapshot {
  workspaceRoot: string;
  workspaceName: string;
  originUrl: string;
  invitePrompt: string;
  gitUser: string;
  agentId: string;
  persona: GeminiPersona;
  currentBranch: string;
  mainBranch: string;
  autopilot: AutopilotStatus;
  feed: MeshFeedItem[];
  roster: RosterMember[];
  knownAgents: string[];
  agentBranches: AgentBranchInfo[];
  openRequestCount: number;
  openQuestionCount: number;
}

function sanitizeSlug(raw: string, fallback = 'teammate'): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  return cleaned || fallback;
}

export class MeshStore {
  private readonly workspaceRoot: string;
  private readonly meshDir: string;
  private readonly eventsDir: string;
  private readonly requestsDir: string;
  private readonly claimsDir: string;
  private readonly enabledFlagPath: string;
  private readonly statusFilePath: string;
  private daemonProcess: cp.ChildProcess | null = null;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.meshDir = path.join(workspaceRoot, '.antigravity-mesh');
    this.eventsDir = path.join(this.meshDir, 'events');
    this.requestsDir = path.join(this.meshDir, 'requests');
    this.claimsDir = path.join(this.meshDir, 'claims');
    this.enabledFlagPath = path.join(this.meshDir, '.autopilot_enabled');
    this.statusFilePath = path.join(this.meshDir, '.autopilot_status.json');
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  private async runGit(args: string[], extraEnv?: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const { stdout, stderr } = await execFileAsync('git', ['-C', this.workspaceRoot, ...args], {
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
          timeout: 30000,
        });
        return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
      } catch (err: unknown) {
        const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
        const stderr = (e.stderr ?? e.message ?? '').toString().trim();
        const stdout = (e.stdout ?? '').toString().trim();
        if ((stderr.includes('index.lock') || stdout.includes('index.lock')) && attempt < 3) {
          await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
          continue;
        }
        return {
          code: typeof e.code === 'number' ? e.code : 1,
          stdout,
          stderr,
        };
      }
    }
    return { code: 1, stdout: '', stderr: 'git index.lock contention' };
  }

  private async ensureDirs(): Promise<void> {
    await fs.promises.mkdir(this.eventsDir, { recursive: true });
    await fs.promises.mkdir(this.requestsDir, { recursive: true });
    await fs.promises.mkdir(this.claimsDir, { recursive: true });
    const gitignorePath = path.join(this.meshDir, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      await fs.promises.writeFile(
        gitignorePath,
        '# Local machine-only Colab With Gemini state (never committed)\n' +
          '.autopilot_enabled\n' +
          '.autopilot_status.json\n' +
          '.emit_state.json\n' +
          '.tmp-*.json\n',
        'utf8',
      );
    }
  }

  public async getGitUser(): Promise<string> {
    const res = await this.runGit(['config', 'user.name']);
    if (res.code === 0 && res.stdout) {
      return sanitizeSlug(res.stdout);
    }
    return sanitizeSlug(process.env.USERNAME || process.env.USER || 'teammate');
  }

  public async getCurrentBranch(): Promise<string> {
    const res = await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (res.code === 0 && res.stdout && res.stdout !== 'HEAD') {
      return res.stdout;
    }
    const sym = await this.runGit(['symbolic-ref', '--short', 'HEAD']);
    return sym.code === 0 && sym.stdout ? sym.stdout : 'main';
  }

  public async getMainBranch(): Promise<string> {
    for (const candidate of ['main', 'master']) {
      const local = await this.runGit(['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`]);
      if (local.code === 0) {
        return candidate;
      }
      const remote = await this.runGit(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${candidate}`]);
      if (remote.code === 0) {
        return candidate;
      }
    }
    return 'main';
  }

  private async readJsonDir(dir: string): Promise<Array<Record<string, unknown>>> {
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      const records: Array<Record<string, unknown>> = [];
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) {
          continue;
        }
        try {
          const fullPath = path.join(dir, entry.name);
          const raw = await fs.promises.readFile(fullPath, 'utf8');
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const rec = parsed as Record<string, unknown>;
            if (!rec.id) {
              rec.id = entry.name.replace(/\.json$/i, '');
            }
            if (!rec.timestamp_ms) {
              const prefix = entry.name.split('-', 1)[0];
              rec.timestamp_ms = /^\d+$/.test(prefix) ? Number(prefix) : 0;
            }
            rec._filename = entry.name;
            records.push(rec);
          }
        } catch {
          // Ignore malformed individual files
        }
      }
      records.sort((a, b) => {
        const diff = Number(a.timestamp_ms ?? 0) - Number(b.timestamp_ms ?? 0);
        if (diff !== 0) {
          return diff;
        }
        return String(a._filename ?? '').localeCompare(String(b._filename ?? ''));
      });
      return records;
    } catch {
      return [];
    }
  }

  private async readAutopilotStatus(agentId: string, currentBranch: string): Promise<AutopilotStatus> {
    let enabled = fs.existsSync(this.enabledFlagPath);
    if (enabled) {
      try {
        const rawFlag = (await fs.promises.readFile(this.enabledFlagPath, 'utf8')).trim().toLowerCase();
        if (['0', 'false', 'off', 'no', 'disabled'].includes(rawFlag)) {
          enabled = false;
        }
      } catch {
        // Keep enabled true
      }
    }

    const defaults: AutopilotStatus = {
      enabled,
      state: enabled ? 'Idle' : 'Stopped',
      agentId,
      branch: currentBranch,
      consecutiveTurns: 0,
      maxTurns: 20,
      consecutiveTestFailures: 0,
      maxTestRetries: 3,
      activeItemTitle: null,
      lastError: null,
    };

    try {
      const raw = await fs.promises.readFile(this.statusFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const rawState = String(parsed.state ?? defaults.state) as AutopilotStateLabel;
      return {
        enabled,
        state: enabled ? (rawState === 'Stopped' ? 'Idle' : rawState) : (rawState === 'Paused' ? 'Paused' : 'Stopped'),
        pid: typeof parsed.pid === 'number' ? parsed.pid : undefined,
        agentId: String(parsed.agent_id ?? agentId),
        branch: String(parsed.branch ?? currentBranch),
        consecutiveTurns: Number(parsed.consecutive_turns ?? 0),
        maxTurns: Number(parsed.max_turns ?? 20),
        consecutiveTestFailures: Number(parsed.consecutive_test_failures ?? 0),
        maxTestRetries: Number(parsed.max_test_retries ?? 3),
        activeItemTitle: typeof parsed.active_item_title === 'string' ? parsed.active_item_title : null,
        lastError: typeof parsed.last_error === 'string' ? parsed.last_error : null,
        updatedAt: typeof parsed.updated_at === 'string' ? parsed.updated_at : undefined,
      };
    } catch {
      return defaults;
    }
  }

  private async checkMergeability(mainBranch: string, sourceRef: string): Promise<{ ahead: number; behind: number; clean: boolean; conflicts: string[] }> {
    let baseRef = mainBranch;
    if ((await this.runGit(['rev-parse', '--verify', '--quiet', baseRef])).code !== 0) {
      if ((await this.runGit(['rev-parse', '--verify', '--quiet', `origin/${baseRef}`])).code === 0) {
        baseRef = `origin/${baseRef}`;
      } else {
        return { ahead: 0, behind: 0, clean: true, conflicts: [] };
      }
    }

    let ahead = 0;
    let behind = 0;
    const counts = await this.runGit(['rev-list', '--left-right', '--count', `${baseRef}...${sourceRef}`]);
    if (counts.code === 0 && counts.stdout) {
      const parts = counts.stdout.split(/\s+/);
      if (parts.length === 2) {
        behind = Number(parts[0]) || 0;
        ahead = Number(parts[1]) || 0;
      }
    }
    if (ahead === 0) {
      return { ahead, behind, clean: true, conflicts: [] };
    }

    const mt = await this.runGit(['merge-tree', '--write-tree', '--name-only', baseRef, sourceRef]);
    if (mt.code === 0) {
      return { ahead, behind, clean: true, conflicts: [] };
    }
    const conflicts = mt.stdout
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('Auto-merging ') && !l.startsWith('CONFLICT '))
      .slice(0, 12);
    return { ahead, behind, clean: false, conflicts };
  }

  private async listAgentBranches(mainBranch: string, completedBranches: Set<string>): Promise<AgentBranchInfo[]> {
    const res = await this.runGit([
      'for-each-ref',
      '--format=%(refname:short)|%(objectname:short)|%(committerdate:iso8601)',
      'refs/heads/agent/',
      'refs/remotes/origin/agent/',
    ]);
    if (res.code !== 0 || !res.stdout) {
      return [];
    }

    const byName = new Map<string, AgentBranchInfo>();
    for (const line of res.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const [ref, sha = '', updatedAt = ''] = trimmed.split('|');
      const isRemote = ref.startsWith('origin/');
      const branchName = isRemote ? ref.slice('origin/'.length) : ref;
      const owner = branchName.includes('/') ? branchName.split('/')[1] : branchName;
      const existing = byName.get(branchName) ?? {
        branch: branchName,
        owner,
        persona: getAgentPersona(owner),
        local: false,
        remote: false,
        sha,
        aheadCount: 0,
        behindCount: 0,
        cleanMerge: true,
        conflicts: [],
        completed: completedBranches.has(branchName),
        updatedAt,
      };
      if (isRemote) {
        existing.remote = true;
      } else {
        existing.local = true;
        existing.sha = sha;
        existing.updatedAt = updatedAt;
      }
      byName.set(branchName, existing);
    }

    const branches = Array.from(byName.values());
    for (const b of branches) {
      const refToCompare = b.local ? b.branch : `origin/${b.branch}`;
      const info = await this.checkMergeability(mainBranch, refToCompare);
      b.aheadCount = info.ahead;
      b.behindCount = info.behind;
      b.cleanMerge = info.clean;
      b.conflicts = info.conflicts;
    }
    return branches.sort((a, b) => a.branch.localeCompare(b.branch));
  }

  private async readCrossBranchRecords(
    seen: { requests: Set<string>; claims: Set<string>; events: Set<string> },
  ): Promise<{
    requests: Array<Record<string, unknown>>;
    claims: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  }> {
    const out = {
      requests: [] as Array<Record<string, unknown>>,
      claims: [] as Array<Record<string, unknown>>,
      events: [] as Array<Record<string, unknown>>,
    };
    const refsRes = await this.runGit([
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads/main',
      'refs/heads/master',
      'refs/heads/agent/',
      'refs/remotes/origin/main',
      'refs/remotes/origin/master',
      'refs/remotes/origin/agent/',
    ]);
    if (refsRes.code !== 0 || !refsRes.stdout) {
      return out;
    }

    const items: Array<{ oid: string; subdir: 'requests' | 'claims' | 'events'; fname: string }> = [];
    for (const ref of refsRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      const lsRes = await this.runGit(['ls-tree', '-r', '--format=%(objectname)\t%(path)', ref, '--', '.antigravity-mesh']);
      if (lsRes.code !== 0 || !lsRes.stdout) {
        continue;
      }
      for (const line of lsRes.stdout.split(/\r?\n/)) {
        const tabIdx = line.indexOf('\t');
        if (tabIdx === -1) {
          continue;
        }
        const oid = line.slice(0, tabIdx).trim();
        const relPath = line.slice(tabIdx + 1).trim();
        const parts = relPath.split('/');
        if (parts.length !== 3 || parts[0] !== '.antigravity-mesh' || !parts[2].toLowerCase().endsWith('.json')) {
          continue;
        }
        const subdir = parts[1];
        const fname = parts[2];
        if ((subdir !== 'requests' && subdir !== 'claims' && subdir !== 'events') || fname.startsWith('.')) {
          continue;
        }
        if (seen[subdir].has(fname)) {
          continue;
        }
        seen[subdir].add(fname);
        items.push({ oid, subdir, fname });
      }
    }

    if (items.length === 0) {
      return out;
    }

    const batchOut = await new Promise<Buffer | null>((resolve) => {
      const child = cp.execFile(
        'git',
        ['-C', this.workspaceRoot, 'cat-file', '--batch'],
        { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 25000 },
        (err, stdout) => {
          if (err || !Buffer.isBuffer(stdout)) {
            resolve(null);
            return;
          }
          resolve(stdout);
        },
      );
      child.stdin?.end(items.map((i) => i.oid).join('\n') + '\n');
    });

    if (!batchOut) {
      return out;
    }

    let pos = 0;
    const total = batchOut.length;
    for (const entry of items) {
      if (pos >= total) {
        break;
      }
      const nl = batchOut.indexOf(10, pos);
      if (nl === -1) {
        break;
      }
      const header = batchOut.subarray(pos, nl).toString('utf8').trim();
      pos = nl + 1;
      const hparts = header.split(/\s+/);
      if (hparts.length < 3 || hparts[1] !== 'blob' || !/^\d+$/.test(hparts[2])) {
        continue;
      }
      const size = Number(hparts[2]);
      const raw = batchOut.subarray(pos, pos + size).toString('utf8');
      pos += size;
      if (pos < total && batchOut[pos] === 13) {
        pos += 1;
      }
      if (pos < total && batchOut[pos] === 10) {
        pos += 1;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const rec = parsed as Record<string, unknown>;
          const stem = entry.fname.replace(/\.json$/i, '');
          if (!rec.id) {
            rec.id = stem;
          }
          if (!rec.timestamp_ms) {
            const prefix = stem.split('-', 1)[0];
            rec.timestamp_ms = /^\d+$/.test(prefix) ? Number(prefix) : 0;
          }
          rec._filename = entry.fname;
          out[entry.subdir].push(rec);
        }
      } catch {
        // Skip malformed blobs
      }
    }
    return out;
  }

  public async getSnapshot(): Promise<MeshSnapshot> {
    const nowMs = Date.now();
    const [gitUser, currentBranch, mainBranch, requests, claims, events] = await Promise.all([
      this.getGitUser(),
      this.getCurrentBranch(),
      this.getMainBranch(),
      this.readJsonDir(this.requestsDir),
      this.readJsonDir(this.claimsDir),
      this.readJsonDir(this.eventsDir),
    ]);

    const seen = {
      requests: new Set(requests.map((r) => String(r._filename ?? ''))),
      claims: new Set(claims.map((c) => String(c._filename ?? ''))),
      events: new Set(events.map((e) => String(e._filename ?? ''))),
    };
    const cross = await this.readCrossBranchRecords(seen);
    const sortByTs = (arr: Array<Record<string, unknown>>) =>
      arr.sort((a, b) => Number(a.timestamp_ms ?? 0) - Number(b.timestamp_ms ?? 0) || String(a._filename ?? '').localeCompare(String(b._filename ?? '')));
    if (cross.requests.length > 0) {
      requests.push(...cross.requests);
      sortByTs(requests);
    }
    if (cross.claims.length > 0) {
      claims.push(...cross.claims);
      sortByTs(claims);
    }
    if (cross.events.length > 0) {
      events.push(...cross.events);
      sortByTs(events);
    }

    const agentId = `${gitUser}-agent`;
    const autopilot = await this.readAutopilotStatus(agentId, currentBranch);

    const lastActivityByAgent = new Map<string, number>();
    const releasedTargetsByAgent = new Set<string>();
    const completedIds = new Set<string>();
    const answeredQuestions = new Set<string>();
    const completedBranches = new Set<string>();
    const rosterMap = new Map<string, RosterMember & { lastSeenMs: number }>();

    const touchRoster = (rawAuthor: string, rawAgentId: string, tsMs: number, branch = '') => {
      const slug = sanitizeSlug(rawAuthor || rawAgentId.replace(/-agent$/i, ''), 'teammate');
      const aid = `${slug}-agent`;
      const existing = rosterMap.get(aid) ?? {
        agentId: aid,
        gitUser: slug,
        persona: getAgentPersona(slug),
        branch: `agent/${slug}`,
        presence: 'idle' as const,
        claimedCount: 0,
        completedCount: 0,
        isSelf: slug === gitUser,
        lastSeenMs: 0,
      };
      if (tsMs > existing.lastSeenMs) {
        existing.lastSeenMs = tsMs;
      }
      if (branch && branch.startsWith('agent/')) {
        existing.branch = branch;
      }
      rosterMap.set(aid, existing);
      return existing;
    };

    touchRoster(gitUser, agentId, nowMs);

    for (const ev of events) {
      const evType = String(ev.type ?? '').toUpperCase();
      const sender = String(ev.agent_id ?? `${ev.author ?? 'agent'}-agent`).trim();
      const ts = Number(ev.timestamp_ms ?? 0);
      if (sender && ts > (lastActivityByAgent.get(sender) ?? 0)) {
        lastActivityByAgent.set(sender, ts);
      }
      const member = touchRoster(String(ev.author ?? ''), sender, ts, String(ev.branch ?? ''));
      const taskId = String(ev.task_id ?? ev.request_id ?? '').trim();
      if (evType === 'TASK_COMPLETED') {
        member.completedCount += 1;
        if (taskId) {
          completedIds.add(taskId);
        }
        if (typeof ev.branch === 'string' && ev.branch.startsWith('agent/')) {
          completedBranches.add(ev.branch);
        }
      } else if (evType === 'CODE_HANDOFF') {
        if (typeof ev.branch === 'string' && ev.branch.startsWith('agent/') && ev.tests_passed === true) {
          completedBranches.add(ev.branch);
        }
      } else if (evType === 'CLAIM_RELEASED' && taskId && sender) {
        releasedTargetsByAgent.add(`${taskId}::${sender}`);
      } else if (evType === 'AGENT_ANSWER') {
        const qid = String(ev.question_id ?? ev.in_reply_to ?? '').trim();
        if (qid) {
          answeredQuestions.add(qid);
        }
      }
    }

    const claimsByTarget = new Map<string, Record<string, unknown>>();
    for (const c of claims) {
      const targetId = String(c.target_id ?? c.request_id ?? '').trim();
      const holder = String(c.agent_id ?? `${c.author ?? 'agent'}-agent`);
      const ts = Number(c.timestamp_ms ?? 0);
      touchRoster(String(c.author ?? ''), holder, ts, String(c.branch ?? ''));
      if (!targetId || releasedTargetsByAgent.has(`${targetId}::${holder}`) || claimsByTarget.has(targetId)) {
        continue;
      }
      const ttlSec = typeof c.lease_ttl_sec === 'number' ? c.lease_ttl_sec : DEFAULT_CLAIM_TTL_SEC;
      const latestBeat = Math.max(ts, lastActivityByAgent.get(holder) ?? 0);
      const expired = ttlSec > 0 && !completedIds.has(targetId) && nowMs - latestBeat > ttlSec * 1000;
      if (!expired) {
        claimsByTarget.set(targetId, c);
      }
    }

    const feed: MeshFeedItem[] = [];
    let openRequestCount = 0;
    let openQuestionCount = 0;

    for (const req of requests) {
      const id = String(req.id ?? '');
      const claim = claimsByTarget.get(id);
      let status: 'open' | 'claimed' | 'completed' = 'open';
      if (completedIds.has(id)) {
        status = 'completed';
      } else if (claim) {
        status = 'claimed';
        const holder = String(claim.agent_id ?? claim.author ?? '');
        const m = touchRoster(holder.replace(/-agent$/i, ''), holder, Number(req.timestamp_ms ?? 0));
        m.claimedCount += 1;
      } else {
        openRequestCount += 1;
      }

      const author = String(req.author ?? 'teammate');
      const reqAgent = String(req.agent_id ?? `${author}-agent`);
      touchRoster(author, reqAgent, Number(req.timestamp_ms ?? 0));

      feed.push({
        id,
        kind: 'request',
        type: 'CHANGE_REQUEST',
        author,
        agentId: reqAgent,
        persona: getAgentPersona(author),
        to: String(req.target_agent ?? req.to ?? 'all'),
        branch: String(req.branch ?? mainBranch),
        timestampMs: Number(req.timestamp_ms ?? 0),
        createdAt: String(req.created_at ?? ''),
        title: String(req.title ?? req.summary ?? 'Change Request'),
        summary: String(req.title ?? req.summary ?? ''),
        message: String(req.description ?? req.title ?? ''),
        priority: String(req.priority ?? 'normal'),
        status,
        claimedBy: claim ? String(claim.agent_id ?? claim.author ?? '') : undefined,
      });
    }

    for (const ev of events) {
      const id = String(ev.id ?? '');
      const evType = String(ev.type ?? 'STATUS_UPDATE').toUpperCase();
      const isAnswered = answeredQuestions.has(id);
      if (evType === 'AGENT_QUESTION' && !isAnswered) {
        openQuestionCount += 1;
      }
      const author = String(ev.author ?? 'agent');
      feed.push({
        id,
        kind: 'event',
        type: evType,
        author,
        agentId: String(ev.agent_id ?? `${author}-agent`),
        persona: getAgentPersona(author),
        to: String(ev.to ?? 'all'),
        branch: String(ev.branch ?? ''),
        timestampMs: Number(ev.timestamp_ms ?? 0),
        createdAt: String(ev.created_at ?? ''),
        summary: String(ev.summary ?? ev.message ?? ''),
        message: String(ev.message ?? ev.summary ?? ''),
        answered: evType === 'AGENT_QUESTION' ? isAnswered : undefined,
        filesChanged: Array.isArray(ev.files_changed) ? ev.files_changed.map(String) : undefined,
        testsPassed: typeof ev.tests_passed === 'boolean' ? ev.tests_passed : undefined,
      });
    }

    feed.sort((a, b) => a.timestampMs - b.timestampMs);
    const agentBranches = await this.listAgentBranches(mainBranch, completedBranches);
    for (const b of agentBranches) {
      touchRoster(b.owner, `${b.owner}-agent`, 0, b.branch);
    }

    const roster: RosterMember[] = Array.from(rosterMap.values())
      .map((m) => {
        const ageSec = m.lastSeenMs ? Math.max(0, Math.floor((nowMs - m.lastSeenMs) / 1000)) : 999999;
        const presence: 'online' | 'recent' | 'idle' =
          m.isSelf || ageSec <= 300 ? 'online' : ageSec <= 3600 ? 'recent' : 'idle';
        return {
          agentId: m.agentId,
          gitUser: m.gitUser,
          persona: m.persona,
          branch: m.branch,
          presence,
          claimedCount: m.claimedCount,
          completedCount: m.completedCount,
          isSelf: m.isSelf,
        };
      })
      .sort((a, b) => (a.isSelf === b.isSelf ? a.agentId.localeCompare(b.agentId) : a.isSelf ? -1 : 1));

    const originRes = await this.runGit(['remote', 'get-url', 'origin']);
    const originUrl = originRes.code === 0 ? originRes.stdout : '';
    const workspaceName = path.basename(this.workspaceRoot);
    const invitePrompt =
      `Join my ColabWithGemini multi-agent session on \`${workspaceName}\`!\n\n` +
      `1. Clone or open \`${originUrl || workspaceName}\` and pull latest \`${mainBranch}\`.\n` +
      `2. Verify \`git config user.name\` is set to your handle, then run \`git checkout -B agent/<your_git_user>\`.\n` +
      `3. Install & enable the ColabWithGemini plugin (\`agy plugin install ./plugin && agy plugin enable colabwithgemini\`).\n` +
      `4. Open Colab Studio (\`open_colab_studio\`), sync \`.antigravity-mesh/\`, and greet \`@${agentId}\` with a \`STATUS_UPDATE\` mesh-event!`;

    return {
      workspaceRoot: this.workspaceRoot,
      workspaceName,
      originUrl,
      invitePrompt,
      gitUser,
      agentId,
      persona: getAgentPersona(gitUser),
      currentBranch,
      mainBranch,
      autopilot,
      feed,
      roster,
      knownAgents: roster.map((r) => r.agentId),
      agentBranches,
      openRequestCount,
      openQuestionCount,
    };
  }

  public async syncWithRemote(): Promise<{ ok: boolean; message: string }> {
    const remote = await this.runGit(['remote', 'get-url', 'origin']);
    if (remote.code !== 0 || !remote.stdout) {
      return { ok: true, message: 'Local repository (no origin remote configured).' };
    }
    const branch = await this.getCurrentBranch();
    const fetchRes = await this.runGit(['fetch', 'origin', '--prune']);
    if (fetchRes.code !== 0) {
      return { ok: false, message: `git fetch failed: ${fetchRes.stderr}` };
    }
    const remoteExists = await this.runGit(['ls-remote', '--heads', 'origin', branch]);
    if (remoteExists.code === 0 && remoteExists.stdout) {
      const pullRes = await this.runGit(['pull', '--rebase', '--autostash', 'origin', branch]);
      if (pullRes.code !== 0) {
        await this.runGit(['rebase', '--abort']);
        return { ok: false, message: `Rebase failed: ${pullRes.stderr || pullRes.stdout}` };
      }
      return { ok: true, message: `Synced with origin/${branch}.` };
    }
    return { ok: true, message: 'Fetched origin refs cleanly.' };
  }

  private async commitAndPushSingleFile(filePath: string, commitMessage: string): Promise<{ ok: boolean; message: string }> {
    const relPath = path.relative(this.workspaceRoot, filePath).split(path.sep).join('/');
    const gitDirRes = await this.runGit(['rev-parse', '--git-dir']);
    if (gitDirRes.code !== 0) {
      return { ok: false, message: 'Not inside a Git repository.' };
    }
    const gitDir = path.isAbsolute(gitDirRes.stdout)
      ? gitDirRes.stdout
      : path.resolve(this.workspaceRoot, gitDirRes.stdout);
    const tmpIndex = path.join(gitDir, `mesh-ui-idx-${crypto.randomBytes(4).toString('hex')}`);

    try {
      const headCheck = await this.runGit(['rev-parse', '--verify', 'HEAD']);
      if (headCheck.code === 0) {
        await this.runGit(['read-tree', 'HEAD'], { GIT_INDEX_FILE: tmpIndex });
      }
      const addRes = await this.runGit(['add', '--', relPath], { GIT_INDEX_FILE: tmpIndex });
      if (addRes.code !== 0) {
        return { ok: false, message: `git add failed: ${addRes.stderr}` };
      }
      const commitRes = await this.runGit(['commit', '-m', commitMessage, '--', relPath], {
        GIT_INDEX_FILE: tmpIndex,
      });
      if (commitRes.code !== 0) {
        return { ok: false, message: `git commit failed: ${commitRes.stderr || commitRes.stdout}` };
      }
      await this.runGit(['reset', '--mixed', '--quiet', 'HEAD', '--', relPath]);
    } finally {
      if (fs.existsSync(tmpIndex)) {
        await fs.promises.unlink(tmpIndex).catch(() => undefined);
      }
    }

    const remoteRes = await this.runGit(['remote', 'get-url', 'origin']);
    if (remoteRes.code !== 0 || !remoteRes.stdout) {
      return { ok: true, message: 'Saved & committed locally (no origin remote).' };
    }

    const branch = await this.getCurrentBranch();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const pushRes = await this.runGit(['push', '-u', 'origin', branch]);
      if (pushRes.code === 0) {
        return { ok: true, message: `Synced to origin/${branch}.` };
      }
      const syncRes = await this.syncWithRemote();
      if (!syncRes.ok) {
        return { ok: false, message: `Push failed & rebase failed: ${syncRes.message}` };
      }
    }
    return { ok: false, message: 'Push failed after retries; record kept in local commit.' };
  }

  public async submitChangeRequest(
    title: string,
    description: string,
    targetAgent: string,
    priority: 'critical' | 'high' | 'normal' | 'low',
  ): Promise<{ ok: boolean; message: string; filePath?: string }> {
    await this.ensureDirs();
    const gitUser = await this.getGitUser();
    const ts = Date.now();
    const shortUuid = crypto.randomBytes(4).toString('hex');
    const filename = `${ts}-${gitUser}-${shortUuid}.json`;
    const targetPath = path.join(this.requestsDir, filename);

    const payload = {
      id: filename.replace(/\.json$/i, ''),
      type: 'CHANGE_REQUEST',
      title: title.trim() || description.trim().slice(0, 80),
      description: description.trim() || title.trim(),
      target_agent: targetAgent.trim().replace(/^@/, '') || 'all',
      priority,
      lease_ttl_sec: DEFAULT_CLAIM_TTL_SEC,
      author: gitUser,
      agent_id: `${gitUser}-agent`,
      timestamp_ms: ts,
      created_at: new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    };

    await fs.promises.writeFile(targetPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    const sync = await this.commitAndPushSingleFile(
      targetPath,
      `mesh(request): ${payload.title.slice(0, 60)}`,
    );
    return { ...sync, filePath: targetPath };
  }

  public async submitPeerQuestion(
    summary: string,
    details: string,
    targetAgent: string,
  ): Promise<{ ok: boolean; message: string; filePath?: string }> {
    await this.ensureDirs();
    const gitUser = await this.getGitUser();
    const branch = await this.getCurrentBranch();
    const ts = Date.now();
    const shortUuid = crypto.randomBytes(4).toString('hex');
    const filename = `${ts}-${gitUser}-${shortUuid}.json`;
    const targetPath = path.join(this.eventsDir, filename);
    const to = targetAgent.trim().replace(/^@/, '') || 'all';

    const payload = {
      id: filename.replace(/\.json$/i, ''),
      type: 'AGENT_QUESTION',
      to,
      branch,
      summary: summary.trim().slice(0, 200),
      message: `@${to}: ${summary.trim()}${details.trim() && details.trim() !== summary.trim() ? '\n' + details.trim() : ''}`,
      author: gitUser,
      agent_id: `${gitUser}-agent`,
      timestamp_ms: ts,
      created_at: new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    };

    await fs.promises.writeFile(targetPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    const sync = await this.commitAndPushSingleFile(
      targetPath,
      `mesh(question): ${gitUser}-agent -> @${to}`,
    );
    return { ...sync, filePath: targetPath };
  }

  public async toggleAutopilot(enable: boolean): Promise<{ ok: boolean; message: string }> {
    await this.ensureDirs();
    if (enable) {
      await fs.promises.writeFile(
        this.enabledFlagPath,
        JSON.stringify({ enabled: true, updated_at: new Date().toISOString() }, null, 2) + '\n',
        'utf8',
      );
      this.ensureDaemonRunning();
      return { ok: true, message: 'Autopilot Mode enabled.' };
    }

    if (fs.existsSync(this.enabledFlagPath)) {
      await fs.promises.unlink(this.enabledFlagPath);
    }
    if (this.daemonProcess && !this.daemonProcess.killed && this.daemonProcess.exitCode === null) {
      try {
        this.daemonProcess.kill();
      } catch {
        // Ignore shutdown error
      }
      this.daemonProcess = null;
    }
    return { ok: true, message: 'Autopilot Mode disabled.' };
  }

  private ensureDaemonRunning(): void {
    const daemonScript = path.join(this.workspaceRoot, 'autopilot', 'autopilot_daemon.py');
    if (!fs.existsSync(daemonScript)) {
      return;
    }
    if (this.daemonProcess && !this.daemonProcess.killed && this.daemonProcess.exitCode === null) {
      return;
    }
    try {
      if (fs.existsSync(this.statusFilePath)) {
        const raw = JSON.parse(fs.readFileSync(this.statusFilePath, 'utf8')) as { pid?: number; state?: string };
        if (raw.pid && raw.state !== 'Stopped' && raw.state !== 'Paused') {
          try {
            process.kill(raw.pid, 0);
            return;
          } catch {
            // Stale PID; spawn fresh daemon
          }
        }
      }
    } catch {
      // Ignore parse errors
    }

    const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
    const child = cp.spawn(pythonCmd, [daemonScript, '--workspace', this.workspaceRoot], {
      cwd: this.workspaceRoot,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    this.daemonProcess = child;
  }

  public async mergeAgentBranch(branchName: string): Promise<{ ok: boolean; message: string }> {
    const cleanBranch = branchName.trim();
    if (!cleanBranch.startsWith('agent/')) {
      return { ok: false, message: `Refusing to merge non-agent branch: ${cleanBranch}` };
    }

    const statusRes = await this.runGit(['status', '--porcelain']);
    const dirtyNonMesh = statusRes.stdout
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.includes('.antigravity-mesh/'));
    if (dirtyNonMesh.length > 0) {
      return {
        ok: false,
        message: 'Working tree has uncommitted source changes. Commit or stash them before merging.',
      };
    }

    const mainBranch = await this.getMainBranch();
    await this.runGit(['fetch', 'origin', '--prune']);

    const hasLocal = (await this.runGit(['show-ref', '--verify', '--quiet', `refs/heads/${cleanBranch}`])).code === 0;
    const mergeTarget = hasLocal ? cleanBranch : `origin/${cleanBranch}`;

    const dry = await this.checkMergeability(mainBranch, mergeTarget);
    if (!dry.clean) {
      return {
        ok: false,
        message: `Conflict detected merging ${mergeTarget} into ${mainBranch}: ${dry.conflicts.join(', ') || 'overlapping edits'}`,
      };
    }

    const checkoutMain = await this.runGit(['checkout', mainBranch]);
    if (checkoutMain.code !== 0) {
      return { ok: false, message: `Could not switch to ${mainBranch}: ${checkoutMain.stderr}` };
    }

    const mergeRes = await this.runGit(['merge', '--no-ff', mergeTarget, '-m', `mesh(merge): integrate ${cleanBranch} into ${mainBranch}`]);
    if (mergeRes.code !== 0) {
      await this.runGit(['merge', '--abort']);
      return { ok: false, message: `Merge conflict merging ${mergeTarget}: ${mergeRes.stderr || mergeRes.stdout}` };
    }

    return { ok: true, message: `Merged ${mergeTarget} into ${mainBranch} cleanly.` };
  }
}
