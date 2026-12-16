import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { NativeSession, Request, SessionEvent, SessionOptions, Workspace } from './contracts.js';
import { describeWorkspace, prepareWorkspace } from './workspace.js';
import { paths, persist } from './store.js';

interface Member {
  id: string;
  status: 'starting' | 'running' | 'idle' | 'stopping' | 'stopped' | 'failed' | 'cleanup-pending';
  cwd: string;
  workspace: Workspace | 'snapshot';
  session?: string;
  tokens: number;
  acceptedRevision?: number;
  output?: string;
  outcome?: 'interrupted' | 'settled';
  previousSession?: string;
  error?: string;
}
interface Slot {
  member: Member;
  cancellation: AbortController;
  cleanup?: () => Promise<void>;
  session?: NativeSession;
  ready: Promise<void>;
  admission?: Promise<void>;
  stopping?: Promise<void>;
}

function errorText(error: unknown) {
  return (error instanceof Error ? error.message : 'Operation failed').slice(0, 500);
}

// Preserve native session identities without imposing a task graph on the peers.
export class Controller {
  private readonly createdAt = Date.now();
  private readonly cwd = realpathSync(process.cwd());
  private readonly members: Slot[] = [];
  private readonly retries = new Map<string, { hash: string; result: Promise<unknown> }>();
  private readonly files;
  private readonly coordination;
  private readonly backend;
  private readonly maxAgents;
  private readonly workspace;
  private readonly updates: string[] = [];
  private status: 'open' | 'closing' | 'closed' | 'cleanup-pending' = 'open';
  private reason?: string;
  private storageError?: string;
  private timer?: NodeJS.Timeout;
  private tokens = 0;
  private closing?: Promise<unknown>;

  readonly run: string;
  private readonly config: Request;
  private readonly shutdown: () => void;

  constructor(run: string, config: Request, shutdown: () => void) {
    this.run = run;
    this.config = config;
    this.shutdown = shutdown;
    this.files = paths(run);
    this.backend = config.backend ?? 'codex';
    this.maxAgents = config.maxAgents ?? 6;
    this.workspace = config.workspace ?? 'shared';
    this.coordination = join(this.files.dir, 'coordination');
    mkdirSync(this.files.dir, { mode: 0o700 });
    mkdirSync(this.coordination, { mode: 0o700 });
    mkdirSync(join(this.coordination, 'shared'), { mode: 0o700 });
    this.writeGoal();
    this.record('created');
    if (config.timeMs) this.timer = setTimeout(() => void this.close('deadline'), config.timeMs);
  }

  private goal() {
    return [this.config.goal!, ...this.updates.map((text, i) => 'Update ' + (i + 1) + '\n' + text)].join('\n\n');
  }

  private writeGoal() {
    persist(join(this.coordination, 'GOAL.md'), this.goal() + '\n');
  }

  private summary(includeOutput = false) {
    return {
      run: this.run, cwd: this.cwd, status: this.status, reason: this.reason, storageError: this.storageError,
      backend: this.backend, model: this.config.model, createdAt: this.createdAt,
      deadline: this.config.timeMs && this.createdAt + this.config.timeMs,
      maxAgents: this.maxAgents, tokens: this.tokens, maxTokens: this.config.maxTokens,
      revision: this.updates.length, directory: this.files.dir,
      members: this.members.map(({ member }) => {
        const { output, ...details } = member;
        return includeOutput ? { ...details, output } : details;
      }),
    };
  }

  private record(event: string, member?: Member) {
    try {
      persist(this.files.state, JSON.stringify(this.summary(true)) + '\n');
      appendFileSync(join(this.files.dir, 'events.jsonl'), JSON.stringify({
        at: Date.now(), event, id: member?.id, status: member?.status ?? this.status,
        revision: this.updates.length, tokens: this.tokens,
      }) + '\n', { mode: 0o600 });
    } catch (error) {
      if (event === 'created') throw error;
      this.storageError = 'Run record incomplete. Check storage and verify member cleanup.';
      // Never let a recording error prevent stopping live processes or turn
      // a provider callback into an uncaught exception.
      if (this.status === 'open') queueMicrotask(() => {
        if (this.status === 'open') void this.close('storage');
      });
    }
  }

  private observe(member: Member, event: SessionEvent) {
    if (event.type === 'started') member.session = event.session;
    if (event.type === 'output') member.output = event.text.slice(-4096);
    if (event.type === 'usage' && Number.isSafeInteger(event.tokens) && event.tokens > 0) {
      member.tokens += event.tokens;
      this.tokens += event.tokens;
    }
    if (['running', 'starting', 'idle'].includes(member.status)) {
      if (event.type === 'idle') {
        member.status = 'idle';
        member.outcome = event.interrupted ? 'interrupted' : 'settled';
      }
      if (event.type === 'failed') {
        member.status = 'failed';
        member.error = event.error.slice(0, 500);
      }
    }
    this.record(event.type, member);
    if (this.status === 'open' && this.config.maxTokens && this.tokens >= this.config.maxTokens)
      void this.close('tokens');
  }

  private async open(options: SessionOptions): Promise<NativeSession> {
    switch (this.backend) {
      case 'pi': return (await import('./pi.js')).openPi(options);
      case 'orca': return (await import('./orca.js')).openOrca(options);
      case 'sandbox': return (await import('./sandbox.js')).openSandbox(options);
      case 'codex': return (await import('./codex.js')).openCodex(options);
    }
  }

  private prompt(member: Member, message?: string) {
    const others = this.members.filter(s => s.member.status !== 'stopped').map(s => s.member.id);
    return [
      'You are ' + member.id + ' in FreeSwarm. Current members: ' + others.join(', ') + '.',
      this.backend === 'sandbox'
        ? 'Work on your private project snapshot. Report your findings and changes to the caller.'
        : [
          member.workspace === 'worktree' ? 'You are in an isolated candidate worktree.' :
            'You share the current project with the user and other shared peers.',
          'Check the latest goal in ' + join(this.coordination, 'GOAL.md') + '.',
          'Organize yourselves freely. Optional shared notes: ' + join(this.coordination, 'shared') + '.',
        ].join('\n'),
      'Preserve existing edits. Do not reset, commit or spawn more sessions. Report changes and checks.',
      this.goal(), message,
    ].filter(Boolean).join('\n\n');
  }

  private async initialize(slot: Slot, message?: string) {
    const m = slot.member;
    try {
      if (m.workspace === 'worktree') {
        m.cwd = await prepareWorkspace(this.cwd, join(this.files.dir, 'candidate-' + m.id));
      }
      if (m.status !== 'starting' || this.storageError) return;
      slot.session = await this.open({
        cwd: m.cwd, shared: this.coordination, run: this.run, member: m.id, model: this.config.model,
        signal: slot.cancellation.signal,
        retainCleanup: stop => { slot.cleanup = stop; },
        event: event => this.observe(m, event),
      });
      if (m.status !== 'starting' || this.storageError) return;
      const revision = this.updates.length;
      m.status = 'running';
      await slot.session.send(this.prompt(m, message));
      m.acceptedRevision = revision;
      this.record('admitted', m);
    } catch (error) {
      if (!slot.stopping) m.status = 'failed';
      m.error = errorText(error);
      this.record('failed', m);
    }
  }

  spawn(input: Request) {
    const count = input.count ?? (input.action === 'start' ? 2 : 1);
    if (this.members.filter(s => s.member.status !== 'stopped').length + count > this.maxAgents)
      throw new Error('Exceeds maxAgents. Stop an existing member to release a slot.');
    if ((this.backend === 'orca' && input.workspace === 'worktree') || (this.backend === 'sandbox' && input.workspace))
      throw new Error('Workspace override unsupported on this backend');
    const added: Slot[] = [];
    for (let i = 0; i < count; i++) {
      const member: Member = {
        id: 'a' + (this.members.length + 1), status: 'starting', tokens: 0, cwd: this.cwd,
        workspace: this.backend === 'sandbox' ? 'snapshot' : input.workspace ?? this.workspace,
      };
      const slot = { member, cancellation: new AbortController(), ready: Promise.resolve() };
      this.members.push(slot);
      added.push(slot);
    }
    this.record('spawn');
    for (const slot of added) slot.ready = this.initialize(slot, input.message);
    return { ...this.summary(), added: added.map(slot => slot.member.id) };
  }

  private get(id?: string) {
    const slot = this.members.find(s => s.member.id === id);
    if (!slot) throw new Error('Unknown member');
    return slot;
  }

  // Serialize turn admissions per member. A stop may still preempt an in-flight turn.
  private enqueue<T>(slot: Slot, operation: () => Promise<T>) {
    const result = (slot.admission ?? slot.ready).then(operation);
    slot.admission = result.then(() => {}, () => {});
    return result;
  }

  private async send(input: Request) {
    const targets = input.member ? [this.get(input.member)] :
      this.members.filter(s => !['stopping', 'stopped'].includes(s.member.status));
    if (!input.member) {
      if (this.updates.length >= 100 || this.goal().length + input.message!.length > 65_536)
        throw new Error('Goal history limit reached');
      this.updates.push(input.message!);
      try { this.writeGoal(); }
      catch (error) { this.updates.pop(); throw error; }
      this.record('goal');
    }
    const revision = this.updates.length;
    const delivery = await Promise.all(targets.map(slot => this.enqueue(slot, async () => {
      const m = slot.member;
      const id = m.id;
      if (this.storageError || !slot.session || !['running', 'idle'].includes(m.status)) return { id, status: 'unavailable' };
      if (!input.member && (m.acceptedRevision ?? -1) >= revision) return { id, status: 'accepted' };
      const previous = m.status;
      try {
        m.status = 'running';
        delete m.output;
        delete m.outcome;
        const receipt = await slot.session.send(input.message!);
        if (receipt) m.previousSession = receipt.previousSession;
        if (!input.member) m.acceptedRevision = Math.max(m.acceptedRevision ?? 0, revision);
        this.record('admitted', m);
        return { id, status: 'accepted', ...receipt };
      } catch (error) {
        if (m.status === 'running') m.status = previous;
        this.record('delivery-unknown', m);
        return { id, status: 'unknown', error: errorText(error) };
      }
    })));
    return { run: this.run, revision, delivery };
  }

  private async stop(slot: Slot) {
    const m = slot.member;
    if (m.status === 'stopped') return;
    if (slot.stopping) return slot.stopping;
    m.status = 'stopping';
    slot.cancellation.abort();
    this.record('stopping', m);
    slot.stopping = (async () => {
      if (!slot.session) await slot.ready;
      try {
        if (slot.session) await slot.session.stop();
        else await slot.cleanup?.();
        slot.cleanup = undefined;
        slot.session = undefined;
        m.status = 'stopped';
      } catch (error) {
        m.status = 'cleanup-pending';
        m.error = errorText(error);
        slot.stopping = undefined;
      }
      this.record('stop', m);
    })();
    await slot.stopping;
  }

  async close(reason: string) {
    if (this.closing) return this.closing;
    this.status = 'closing';
    this.reason ??= reason;
    clearTimeout(this.timer);
    this.record('closing');
    this.closing = (async () => {
      await Promise.all(this.members.map(slot => this.stop(slot)));
      this.status = this.members.every(s => s.member.status === 'stopped') ? 'closed' : 'cleanup-pending';
      this.record('close');
      if (this.status === 'closed') this.shutdown();
      else this.closing = undefined;
      return this.summary();
    })();
    return this.closing;
  }

  private async handle(input: Request) {
    switch (input.action) {
      case 'list': return this.summary();
      case 'inspect': {
        const m = this.get(input.member).member;
        const changedPaths = m.workspace === 'snapshot' || m.status === 'starting' || (m.workspace === 'worktree' && m.cwd === this.cwd)
          ? undefined : await describeWorkspace(m.cwd);
        return { run: this.run, status: this.status, revision: this.updates.length, member: { ...m }, changedPaths };
      }
      case 'stop': {
        await this.stop(this.get(input.member));
        return this.summary();
      }
      case 'close': return this.close('requested');
    }
    if (this.status !== 'open' || this.storageError) throw new Error('Controller is closing');
    switch (input.action) {
      case 'spawn': return this.spawn(input);
      case 'send': return this.send(input);
      case 'interrupt': {
        const slot = this.get(input.member);
        return this.enqueue(slot, async () => {
          if (!slot.session || slot.member.status !== 'running') throw new Error('No active turn');
          await slot.session.interrupt();
          return this.summary();
        });
      }
      default: throw new Error('Invalid controller action');
    }
  }

  dispatch(input: Request) {
    const key = input.requestId;
    if (!key) return this.handle(input);
    const hash = createHash('sha256').update(JSON.stringify(input, Object.keys(input).sort())).digest('hex');
    const prior = this.retries.get(key);
    if (prior) {
      if (prior.hash !== hash) throw new Error('Conflicting requestId');
      return prior.result;
    }
    if (this.retries.size >= 1024) throw new Error('Too many retry keys for one run');
    const result = this.handle(input);
    this.retries.set(key, { hash, result });
    return result;
  }
}
