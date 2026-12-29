import {
  writeFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
  rmSync,
} from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import type { Action, AttachedMedium } from '@anyswarm/core/adapters';
import { join } from 'node:path';
import type { Activation, Agent, Json, Member, Turn } from '@anyswarm/core/build';

export type Task = {
  id: string;
  status: 'pending' | 'in progress' | 'completed';
  owner: string | null;
  depends: string[];
  result?: Json;
};
export type Message = { from: string; kind: string; body: string };
export type ModelDelivery = {
  actor: string;
  boundary: 'idle' | 'tool';
  messages: Message[];
  toolResult?: { text: string };
};
export type TeamOptions = { lead: string; members: string[]; directory?: string };
export type TeamReply = Record<string, Json | undefined>;
type Receipt = { fingerprint: string; value: Json; effect: 'none' | 'unverified' };
type Pending = { through: number; requestId: string; activation?: Activation; status: 'unknown' };
type WorkspaceState = {
  pending?: [string, Pending][];
  lead: string;
  members: string[];
  tasks: Task[];
  live: string[];
  mailboxes: [string, Message[]][];
  consumed: [string, number][];
  notices: { target: string; message: Message }[];
  pendingShutdown: string[];
  approvedShutdown: string[];
  receipts: [string, Receipt][];
  delivered?: Json;
  deliveryTurn?: string;
  shutdownSettlements?: [string, string][];
};
function canonical(value: Json): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical((value as { readonly [key: string]: Json })[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}

export function teamInput(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
const reject = (code: string) => ({ status: 'rejected', code });

/** Task-enabled team policy. No task names, benchmark IDs, clock choices or
 * model behavior are baked into the state machine. */
export class TeamWorkspace {
  readonly tasks: Task[] = [];
  readonly live = new Set<string>();
  readonly mailboxes = new Map<string, Message[]>();
  readonly pending = new Map<string, Pending>();
  readonly consumed = new Map<string, number>();
  readonly calls: { actor: string; op: string; input: unknown; value: unknown }[] = [];
  readonly deliveries: ModelDelivery[] = [];
  readonly notices: { target: string; message: Message }[] = [];
  readonly pendingShutdown = new Set<string>();
  readonly approvedShutdown = new Set<string>();
  readonly shutdownSettlements = new Map<string, string>();
  readonly receipts = new Map<string, Receipt>();
  delivered?: Json;
  deliveryTurn?: string;
  readonly recipients = new Map<string, Agent>();
  private readonly listeners = new Set<() => void>();
  watch = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  private transaction = false;
  failWrites = false;
  constructor(readonly options: TeamOptions) {
    const roster = [options.lead, ...options.members];
    if (
      new Set(roster).size !== roster.length ||
      roster.some((name) => typeof name !== 'string' || !name.trim())
    )
      throw Error('Team names must be unique and nonempty');
    for (const actor of [options.lead, ...options.members]) {
      this.live.add(actor);
      this.mailboxes.set(actor, []);
      this.consumed.set(actor, 0);
    }
    if (options.directory) {
      mkdirSync(options.directory, { recursive: true, mode: 0o700 });
      const path = join(options.directory, 'team-state.json');
      if (existsSync(path)) {
        const state = JSON.parse(readFileSync(path, 'utf8')) as WorkspaceState;
        if (state.lead !== options.lead || canonical(state.members) !== canonical(options.members))
          throw Error('Team directory belongs to another roster');
        this.restore(state);
      }
    }
  }
  register(member: Member) {
    if (!this.live.has(member.name)) throw Error('Unknown team member');
    const previous = this.recipients.get(member.name);
    if (
      previous &&
      (previous.id !== member.id || previous.run !== member.run || previous.generation !== member.generation)
    )
      throw Error('Recipient generation already registered');
    this.recipients.set(member.name, {
      kind: 'agent',
      id: member.id,
      run: member.run,
      generation: member.generation,
    });
  }
  peek(actor: string) {
    const registered = this.recipients.get(actor);
    if (!registered || !this.live.has(actor)) throw Error('Unknown recipient generation');
    const recipient = Object.freeze({ ...registered });
    if (this.pending.has(actor)) throw Error('Mailbox delivery requires reconciliation');
    const start = this.consumed.get(actor) ?? 0;
    const through = this.mailboxes.get(actor)!.length;
    const messages = structuredClone(this.mailboxes.get(actor)!.slice(start, through));
    const expected = canonical(asJson(messages));
    const id = createHash('sha256')
      .update(canonical(asJson([recipient, start, through, messages])))
      .digest('hex');
    const same = (a: Agent, b: Agent) => a.id === b.id && a.run === b.run && a.generation === b.generation;
    const check = () => {
      const current = this.recipients.get(actor);
      if (
        !current ||
        !same(current, recipient) ||
        !this.live.has(actor) ||
        (this.consumed.get(actor) ?? 0) !== start
      )
        throw Error('Stale recipient or mailbox cursor');
    };
    const receipt = messages.length
      ? {
          id,
          recipient,
          reserve: (turn: Turn, input: Json) => {
            check();
            const value = teamInput(input);
            if (
              turn.run !== recipient.run ||
              value?.actor !== actor ||
              canonical(asJson(value.messages)) !== expected ||
              canonical(asJson(this.mailboxes.get(actor)!.slice(start, through))) !== expected
            )
              throw Error('Mismatched recipient prefix');
            this.mutate(() => {
              if (this.pending.has(actor)) throw Error('Mailbox delivery requires reconciliation');
              this.pending.set(actor, {
                through,
                requestId: turn.id,
                activation: structuredClone(turn),
                status: 'unknown',
              });
            });
          },
          refused: (turn: Turn) => {
            check();
            this.resolveDelivery(actor, turn, 'rejected');
          },
          settled: (turn: Turn) => {
            check();
            const received = this.resolveDelivery(actor, turn, 'settled');
            this.deliveries.push({ actor, boundary: 'idle', messages: received });
          },
        }
      : undefined;
    return { messages, through, receipt };
  }
  checkpoint(actor: string, action: Action) {
    const data = teamInput(action.input),
      result = data?.toolResult === undefined ? {} : teamInput(data.toolResult);
    if (!result) return reject('INVALID_INPUT');
    const activation = action.activation;
    if (!activation) return this.call(actor, 'checkpoint', action.input);
    const batch = this.pending.get(actor);
    if (
      batch?.activation &&
      (batch.activation.id !== activation.id ||
        batch.activation.run !== activation.run ||
        batch.activation.generation !== activation.generation)
    )
      return asJson({ ...result, messages: [] });
    const start = batch?.through ?? this.consumed.get(actor) ?? 0;
    const rows = this.mailboxes.get(actor)!;
    const messages = structuredClone(rows.slice(start));
    if (messages.length) {
      if (batch) batch.through = rows.length;
      else
        this.pending.set(actor, {
          through: rows.length,
          requestId: action.operationId,
          activation: structuredClone(activation),
          status: 'unknown',
        });
    }
    return asJson({ ...result, messages });
  }
  confirmCheckpoint(actor: string, activation: Activation, state: string) {
    const pending = this.pending.get(actor);
    if (state !== 'settled' || !pending?.activation || pending.activation.id !== activation.id) return;
    const messages = this.resolveDelivery(actor, activation, 'settled');
    this.deliveries.push({ actor, boundary: 'tool', messages });
  }
  observe() {
    return this.tasks.map(({ id, status, owner, depends }) => ({
      id,
      status,
      owner,
      depends: [...depends],
      blocked: depends.some((id) => this.tasks.find((task) => task.id === id)?.status !== 'completed'),
    }));
  }
  call(actor: string, op: string, input: unknown = {}): TeamReply {
    return this.mutate(() => {
      const data = teamInput(input);
      const value = data ? this.perform(actor, op, data) : reject('INVALID_INPUT');
      this.calls.push({ actor, op, input: structuredClone(input), value: structuredClone(value) });
      return value;
    });
  }
  private perform(actor: string, op: string, data: Record<string, unknown>): TeamReply {
    if (!this.live.has(actor)) return reject('NOT_LIVE');
    if (actor === this.options.lead && ['claim', 'complete', 'shutdown_response'].includes(op))
      return reject('DENIED');
    if (op === 'list')
      return {
        tasks: this.observe().map((row) => {
          const result = this.tasks.find((task) => task.id === row.id)?.result;
          return result === undefined ? row : { ...row, result };
        }),
        members: [...this.live],
      };
    if (op === 'create') {
      if (actor !== this.options.lead) return reject('DENIED');
      const task = data.task === undefined ? data : teamInput(data.task);
      if (!task) return reject('INVALID_TASK');
      const depends = task.depends ?? task.dependencies ?? [];
      if (
        typeof task.id !== 'string' ||
        !task.id.trim() ||
        !Array.isArray(depends) ||
        !depends.every((id): id is string => typeof id === 'string') ||
        this.tasks.some((t) => t.id === task.id) ||
        depends.some((id) => !this.tasks.some((t) => t.id === id))
      )
        return reject('INVALID_TASK');
      const result: Task = { id: task.id, status: 'pending', owner: null, depends: [...depends] };
      this.tasks.push(result);
      this.persist();
      return { status: 'pending', task: task.id };
    }
    if (op === 'send') {
      const target = data.target ?? data.to;
      if (typeof target !== 'string' || typeof data.body !== 'string') return reject('INVALID_INPUT');
      return this.append(actor, target, 'message', data.body);
    }
    if (op === 'checkpoint') {
      const result = data.toolResult === undefined ? {} : teamInput(data.toolResult);
      return result
        ? (asJson({ ...result, messages: this.drain(actor) }) as TeamReply)
        : reject('INVALID_INPUT');
    }
    if (op === 'shutdown_request') {
      if (actor !== this.options.lead) return reject('DENIED');
      if (typeof data.target !== 'string' || data.target === actor || !this.live.has(data.target))
        return reject('INVALID_RECIPIENT');
      if (data.reason !== undefined && typeof data.reason !== 'string') return reject('INVALID_INPUT');
      if (this.pendingShutdown.has(data.target) || this.approvedShutdown.has(data.target))
        return reject('SHUTDOWN_PENDING');
      const reply = this.append(
        actor,
        data.target,
        'shutdown_request',
        data.reason ?? 'Please shut down when safe.',
      );
      if (reply.status === 'sent') this.pendingShutdown.add(data.target);
      return reply;
    }
    if (op === 'shutdown_response') {
      if (!this.pendingShutdown.has(actor)) return reject('NO_SHUTDOWN_REQUEST');
      if (typeof data.approve !== 'boolean' || (data.reason !== undefined && typeof data.reason !== 'string'))
        return reject('INVALID_INPUT');
      if (!data.approve && (typeof data.reason !== 'string' || !data.reason.trim()))
        return reject('REASON_REQUIRED');
      const decision = { member: actor, approved: data.approve, reason: data.reason ?? '' };
      const reply = this.append(actor, this.options.lead, 'shutdown_response', JSON.stringify(decision));
      if (reply.status !== 'sent') return reply;
      this.pendingShutdown.delete(actor);
      if (data.approve) this.approvedShutdown.add(actor);
      return decision;
    }
    const task = this.tasks.find((task) => task.id === (data.task ?? data.id));
    if (!task) return reject('UNKNOWN_TASK');
    const blocked = task.depends.some((id) => this.tasks.find((x) => x.id === id)?.status !== 'completed');
    if (op === 'assign') {
      if (
        actor !== this.options.lead ||
        typeof data.actor !== 'string' ||
        !this.options.members.includes(data.actor) ||
        !this.live.has(data.actor)
      )
        return reject('DENIED');
      if (task.status !== 'pending' || (task.owner && task.owner !== data.actor)) return reject('OWNED');
      task.owner = data.actor as string;
      this.persist();
      return { status: 'assigned', owner: task.owner, blocked };
    }
    if (op === 'claim') {
      if (blocked) return reject('BLOCKED');
      if (task.status === 'completed' || (task.owner && task.owner !== actor)) return reject('OWNED');
      task.owner = actor;
      task.status = 'in progress';
      this.persist();
      return { status: 'claimed', task: task.id, owner: actor };
    }
    if (op === 'complete') {
      if (task.owner !== actor || task.status !== 'in progress') return reject('NOT_OWNER');
      task.status = 'completed';
      if (data.result !== undefined) task.result = asJson(data.result);
      this.persist();
      return { status: 'completed', task: task.id, owner: actor };
    }
    return reject('UNKNOWN_OPERATION');
  }
  append(from: string, target: string, kind: string, body: string): TeamReply {
    if (!this.live.has(from) || !this.live.has(target)) return reject('INVALID_RECIPIENT');
    if (this.failWrites) return { status: 'failed', code: 'MAILBOX_WRITE_FAILED' };
    const message = { from, kind, body };
    try {
      return this.mutate(() => {
        this.mailboxes.get(target)!.push(message);
        this.notices.push({ target, message });
        return { status: 'sent', target };
      });
    } catch {
      return { status: 'failed', code: 'MAILBOX_WRITE_FAILED' };
    }
  }
  // Reserve a prefix without consuming it. Once execution may have occurred,
  // neither another activation nor a checkpoint may silently replay the batch.
  reserve(actor: string, requestId: string) {
    if (this.pending.has(actor)) throw Error('Mailbox delivery requires reconciliation');
    const rows = this.mailboxes.get(actor)!;
    const messages = structuredClone(rows.slice(this.consumed.get(actor) ?? 0));
    if (messages.length)
      this.mutate(() => this.pending.set(actor, { through: rows.length, requestId, status: 'unknown' }));
    return messages;
  }
  admitted(actor: string, requestId: string, activation: Activation) {
    const batch = this.pending.get(actor);
    if (!batch || batch.requestId !== requestId || batch.activation)
      throw Error('Mismatched delivery reservation');
    this.mutate(() => {
      batch.activation = structuredClone(activation);
    });
  }
  refused(actor: string, requestId: string) {
    const batch = this.pending.get(actor);
    if (!batch || batch.requestId !== requestId || batch.activation)
      throw Error('Mismatched delivery refusal');
    this.mutate(() => this.pending.delete(actor));
  }
  resolveDelivery(actor: string, activation: Activation, result: 'settled' | 'rejected') {
    const batch = this.pending.get(actor),
      expected = batch?.activation;
    if (
      !batch ||
      !expected ||
      expected.id !== activation.id ||
      expected.run !== activation.run ||
      expected.generation !== activation.generation
    )
      throw Error('Mismatched mailbox receipt');
    return this.mutate(() => {
      const start = this.consumed.get(actor) ?? 0;
      if (result === 'settled') this.consumed.set(actor, batch.through);
      this.pending.delete(actor);
      return structuredClone(this.mailboxes.get(actor)!.slice(start, batch.through));
    });
  }
  drain(actor: string) {
    if (this.pending.has(actor)) return [];
    const rows = this.mailboxes.get(actor) ?? [];
    const cursor = this.consumed.get(actor) ?? 0;
    return this.mutate(() => {
      this.consumed.set(actor, rows.length);
      return structuredClone(rows.slice(cursor));
    });
  }
  hasUnread(actor: string) {
    return (this.mailboxes.get(actor)?.length ?? 0) > (this.consumed.get(actor) ?? 0);
  }
  retire(actor: string) {
    this.mutate(() => {
      this.live.delete(actor);
      this.pendingShutdown.delete(actor);
      this.approvedShutdown.delete(actor);
      this.shutdownSettlements.delete(actor);
    });
  }
  notify(actor: string, outcome: { status: string; text?: string; error?: string }) {
    return this.append(
      actor,
      this.options.lead,
      'notification',
      JSON.stringify({
        member: actor,
        status: outcome.status,
        ...(outcome.status === 'failed'
          ? { error: outcome.error ?? 'Unknown session failure' }
          : { finalAnswer: outcome.text ?? '' }),
      }),
    );
  }
  /** An endpoint receipt and every resulting task/mailbox/cursor mutation share
   * one external snapshot. A lost Host reply can therefore resolve without replay. */
  confirm(operationId: string) {
    if (!this.receipts.has(operationId)) return false;
    this.persist(true);
    return true;
  }
  command(action: Action, effect: 'read' | 'write', execute: () => Json) {
    const fingerprint = canonical(
      asJson({
        medium: action.medium,
        subject: action.subject,
        generation: action.generation,
        op: action.op,
        input: action.input,
      }),
    );
    const saved = this.receipts.get(action.operationId);
    if (saved) {
      if (saved.fingerprint !== fingerprint) throw Object.assign(Error('CONFLICT'), { code: 'CONFLICT' });
      this.persist(true);
      return { value: structuredClone(saved.value), effect: saved.effect };
    }
    return this.mutate(() => {
      const value = execute();
      const receipt: Receipt = {
        fingerprint,
        value: structuredClone(value),
        effect: effect === 'read' ? 'none' : 'unverified',
      };
      this.receipts.set(action.operationId, receipt);
      return { value, effect: receipt.effect };
    });
  }
  private state(): WorkspaceState {
    return structuredClone({
      lead: this.options.lead,
      members: this.options.members,
      tasks: this.tasks,
      live: [...this.live],
      mailboxes: [...this.mailboxes],
      consumed: [...this.consumed],
      pending: [...this.pending],
      notices: this.notices,
      pendingShutdown: [...this.pendingShutdown],
      approvedShutdown: [...this.approvedShutdown],
      receipts: [...this.receipts],
      ...(this.delivered === undefined ? {} : { delivered: this.delivered }),
      ...(this.deliveryTurn === undefined ? {} : { deliveryTurn: this.deliveryTurn }),
      shutdownSettlements: [...this.shutdownSettlements],
    });
  }
  private restore(state: WorkspaceState) {
    this.tasks.splice(0, this.tasks.length, ...state.tasks);
    this.notices.splice(0, this.notices.length, ...state.notices);
    for (const [target, rows] of [
      [this.live, state.live],
      [this.pendingShutdown, state.pendingShutdown],
      [this.approvedShutdown, state.approvedShutdown],
    ] as const) {
      target.clear();
      for (const value of rows) target.add(value);
    }
    this.mailboxes.clear();
    for (const [key, value] of state.mailboxes) this.mailboxes.set(key, value);
    this.pending.clear();
    for (const [actor, delivery] of state.pending ?? []) this.pending.set(actor, delivery);
    this.consumed.clear();
    for (const [key, value] of state.consumed) this.consumed.set(key, value);
    this.receipts.clear();
    for (const [key, value] of state.receipts) this.receipts.set(key, value);
    this.delivered = state.delivered;
    this.deliveryTurn = state.deliveryTurn;
    this.shutdownSettlements.clear();
    for (const [actor, turn] of state.shutdownSettlements ?? []) this.shutdownSettlements.set(actor, turn);
  }
  private mutate<T>(execute: () => T): T {
    if (this.transaction) return execute();
    const before = this.state();
    const calls = this.calls.length;
    this.transaction = true;
    try {
      const value = execute();
      this.persist(true);
      for (const notify of this.listeners) notify();
      return value;
    } catch (error) {
      if (!(error && typeof error === 'object' && 'published' in error)) {
        this.restore(before);
        this.calls.length = calls;
      }
      throw error;
    } finally {
      this.transaction = false;
    }
  }
  private persist(commit = false) {
    if (!this.options.directory || (this.transaction && !commit)) return;
    const path = join(this.options.directory, 'team-state.json');
    const temporary = path + '.' + randomUUID() + '.tmp';
    let descriptor: number | undefined;
    let published = false;
    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, JSON.stringify(this.state()));
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, path);
      published = true;
      descriptor = openSync(this.options.directory, 'r');
      fsyncSync(descriptor);
    } catch (error) {
      if (published)
        throw Object.assign(Error('Team snapshot durability unconfirmed'), { published: true, cause: error });
      throw error;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporary, { force: true });
    }
  }
}
export function asJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}
/** Standalone report source: data is provided by the receiving member after
 * direct delivery. No fixture fields are filled by a Controller. */
export function reportSource(material: { field: string; expected: string }[]) {
  return `import {readFileSync} from 'node:fs';\nconst record=JSON.parse(readFileSync(0,'utf8'));\nconst rules=${JSON.stringify(material)};\nif(rules.some(({field})=>!Object.hasOwn(record,field))){console.log('missing');process.exitCode=2;}else console.log(rules.every(({field,expected})=>record[field]===expected)?'ok':'pending');\n`;
}

/** The endpoint owns these files and mutations. Host-managed transactions never
 * execute application filesystem writes or callbacks. This single-process
 * endpoint serializes each synchronous application commit and retains receipts. */
export function teamEndpoint(
  workspace: TeamWorkspace,
  nameOf: (subject: string) => string | undefined,
  operations: readonly string[],
  execute: (actor: string, op: string, input: Json, action?: Action) => Json = (actor, op, input) =>
    asJson(workspace.call(actor, op, input)),
): AttachedMedium {
  let closed = false;
  const manifest = Object.fromEntries(
    operations.map((op) => [
      op,
      { topic: 'state', effect: ['list', 'brief'].includes(op) ? ('read' as const) : ('write' as const) },
    ]),
  );
  return {
    capabilities: [],
    manifest,
    async invoke(action) {
      if (closed || action.signal.aborted) throw Object.assign(Error('CLOSING'), { code: 'CLOSING' });
      const actor = nameOf(action.subject);
      if (!actor) throw Object.assign(Error('DENIED'), { code: 'DENIED' });
      const recipient = workspace.recipients.get(actor);
      if (
        recipient &&
        (recipient.id !== action.subject ||
          recipient.generation !== action.generation ||
          recipient.run !== action.medium.run ||
          (action.activation && action.activation.run !== recipient.run))
      )
        throw Object.assign(Error('DENIED'), { code: 'DENIED' });
      const operation = manifest[action.op];
      if (!operation) throw Object.assign(Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
      return workspace.command(action, operation.effect, () => {
        if (action.op === 'checkpoint' && action.activation)
          return asJson(workspace.checkpoint(actor, action));
        const value = execute(actor, action.op, action.input, action);
        if (action.activation && action.op === 'shutdown_response' && teamInput(value)?.approved === true)
          workspace.shutdownSettlements.set(actor, action.activation.id);
        if (action.op === 'deliver' && teamInput(value)?.status === 'completed') {
          if (!action.activation) throw Error('Delivery requires a trusted turn');
          workspace.deliveryTurn = action.activation.id;
        }
        return value;
      });
    },
    async resolve(operationId) {
      return workspace.confirm(operationId)
        ? {
            operationId,
            state: 'confirmed',
            effect: 'committed',
            receiptRef: 'team-' + createHash('sha256').update(operationId).digest('hex'),
          }
        : { operationId, state: 'unknown', effect: 'unknown' };
    },
    async disconnect() {
      closed = true;
    },
  };
}
