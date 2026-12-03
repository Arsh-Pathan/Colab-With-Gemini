import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(cp.execFile);

export type AutopilotStateLabel =
  | 'Idle'
  | 'Syncing'
  | 'Agent Thinking'
  | 'Waiting on Peer Agent'
  | 'Paused'
  | 'Stopped';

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
  filesChanged?: string[];
  testsPassed?: boolean;
}

export interface AgentBranchInfo {
  branch: string;
  local: boolean;
  remote: boolean;
  sha: string;
  aheadCount: number;
  completed: boolean;
  updatedAt: string;
}

export interface MeshSnapshot {
  workspaceRoot: string;
  gitUser: string;
  agentId: string;
  currentBranch: string;
  mainBranch: string;
  autopilot: AutopilotStatus;
  feed: MeshFeedItem[];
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
    try {
      const { stdout, stderr } = await execFileAsync('git', ['-C', this.workspaceRoot, ...args], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
        timeout: 30000,
      });
      return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        code: typeof e.code === 'number' ? e.code : 1,
        stdout: (e.stdout ?? '').toString().trim(),
        stderr: (e.stderr ?? e.message ?? '').toString().trim(),
      };
    }
  }

  private async ensureDirs(): Promise<void> {
    await fs.promises.mkdir(this.eventsDir, { recursive: true });
    await fs.promises.mkdir(this.requestsDir, { recursive: true });
    await fs.promises.mkdir(this.claimsDir, { recursive: true });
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
          // Ignore malformed individual files so the feed never breaks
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
    const enabled = fs.existsSync(this.enabledFlagPath);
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
      const existing = byName.get(branchName) ?? {
        branch: branchName,
        local: false,
        remote: false,
        sha,
        aheadCount: 0,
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
      const rev = await this.runGit(['rev-list', '--count', `${mainBranch}..${refToCompare}`]);
      if (rev.code === 0 && /^\d+$/.test(rev.stdout)) {
        b.aheadCount = Number(rev.stdout);
      }
    }
    return branches.sort((a, b) => a.branch.localeCompare(b.branch));
  }

  public async getSnapshot(): Promise<MeshSnapshot> {
    await this.ensureDirs();
    const [gitUser, currentBranch, mainBranch, requests, claims, events] = await Promise.all([
      this.getGitUser(),
      this.getCurrentBranch(),
      this.getMainBranch(),
      this.readJsonDir(this.requestsDir),
      this.readJsonDir(this.claimsDir),
      this.readJsonDir(this.eventsDir),
    ]);

    const agentId = `${gitUser}-agent`;
    const autopilot = await this.readAutopilotStatus(agentId, currentBranch);

    const claimsByTarget = new Map<string, Record<string, unknown>>();
    for (const c of claims) {
      const targetId = String(c.target_id ?? c.request_id ?? '').trim();
      if (targetId && !claimsByTarget.has(targetId)) {
        claimsByTarget.set(targetId, c);
      }
    }

    const completedIds = new Set<string>();
    const answeredQuestions = new Set<string>();
    const completedBranches = new Set<string>();
    const knownAgentsSet = new Set<string>([agentId]);

    for (const ev of events) {
      const evType = String(ev.type ?? '').toUpperCase();
      const sender = String(ev.agent_id ?? ev.author ?? '').trim();
      if (sender) {
        knownAgentsSet.add(sender);
      }
      const taskId = String(ev.task_id ?? ev.request_id ?? '').trim();
      if (evType === 'TASK_COMPLETED') {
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
      } else if (evType === 'AGENT_ANSWER') {
        const qid = String(ev.question_id ?? ev.in_reply_to ?? '').trim();
        if (qid) {
          answeredQuestions.add(qid);
        }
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
      } else {
        openRequestCount += 1;
      }

      const author = String(req.author ?? 'teammate');
      const reqAgent = String(req.agent_id ?? `${author}-agent`);
      knownAgentsSet.add(reqAgent);

      feed.push({
        id,
        kind: 'request',
        type: 'CHANGE_REQUEST',
        author,
        agentId: reqAgent,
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
      if (evType === 'AGENT_QUESTION' && !answeredQuestions.has(id)) {
        openQuestionCount += 1;
      }
      feed.push({
        id,
        kind: 'event',
        type: evType,
        author: String(ev.author ?? 'agent'),
        agentId: String(ev.agent_id ?? `${ev.author ?? 'agent'}-agent`),
        to: String(ev.to ?? 'all'),
        branch: String(ev.branch ?? ''),
        timestampMs: Number(ev.timestamp_ms ?? 0),
        createdAt: String(ev.created_at ?? ''),
        summary: String(ev.summary ?? ev.message ?? ''),
        message: String(ev.message ?? ev.summary ?? ''),
        filesChanged: Array.isArray(ev.files_changed) ? ev.files_changed.map(String) : undefined,
        testsPassed: typeof ev.tests_passed === 'boolean' ? ev.tests_passed : undefined,
      });
    }

    feed.sort((a, b) => a.timestampMs - b.timestampMs);
    const agentBranches = await this.listAgentBranches(mainBranch, completedBranches);

    return {
      workspaceRoot: this.workspaceRoot,
      gitUser,
      agentId,
      currentBranch,
      mainBranch,
      autopilot,
      feed,
      knownAgents: Array.from(knownAgentsSet).sort(),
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
        return { ok: true, message: `Request pushed to origin/${branch}.` };
      }
      const syncRes = await this.syncWithRemote();
      if (!syncRes.ok) {
        return { ok: false, message: `Push failed & rebase failed: ${syncRes.message}` };
      }
    }
    return { ok: false, message: 'Push failed after retries; request kept in local commit.' };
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
    return { ok: true, message: 'Autopilot Mode disabled (daemon will stop cleanly).' };
  }

  private ensureDaemonRunning(): void {
    const daemonScript = path.join(this.workspaceRoot, 'autopilot', 'autopilot_daemon.py');
    if (!fs.existsSync(daemonScript)) {
      return;
    }
    if (this.daemonProcess && !this.daemonProcess.killed && this.daemonProcess.exitCode === null) {
      return;
    }
    // Check if an external daemon recently updated .autopilot_status.json with an active PID
    try {
      if (fs.existsSync(this.statusFilePath)) {
        const raw = JSON.parse(fs.readFileSync(this.statusFilePath, 'utf8')) as { pid?: number; state?: string };
        if (raw.pid && raw.state !== 'Stopped' && raw.state !== 'Paused') {
          try {
            process.kill(raw.pid, 0);
            return; // External daemon is alive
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

    const checkoutMain = await this.runGit(['checkout', mainBranch]);
    if (checkoutMain.code !== 0) {
      return { ok: false, message: `Could not switch to ${mainBranch}: ${checkoutMain.stderr}` };
    }

    // Ensure local agent branch or remote tracking ref is merged
    const hasLocal = (await this.runGit(['show-ref', '--verify', '--quiet', `refs/heads/${cleanBranch}`])).code === 0;
    const mergeTarget = hasLocal ? cleanBranch : `origin/${cleanBranch}`;
    const mergeRes = await this.runGit(['merge', '--no-ff', mergeTarget, '-m', `mesh(merge): integrate ${cleanBranch} into ${mainBranch}`]);
    if (mergeRes.code !== 0) {
      await this.runGit(['merge', '--abort']);
      return { ok: false, message: `Merge conflict merging ${mergeTarget}: ${mergeRes.stderr || mergeRes.stdout}` };
    }

    return { ok: true, message: `Merged ${mergeTarget} into ${mainBranch} cleanly.` };
  }
}
