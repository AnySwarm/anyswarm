import { writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@anyswarm/core/build';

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
  readonly consumed = new Map<string, number>();
  readonly calls: { actor: string; op: string; input: unknown; value: unknown }[] = [];
  readonly deliveries: ModelDelivery[] = [];
  readonly notices: { target: string; message: Message }[] = [];
  readonly pendingShutdown = new Set<string>();
  readonly approvedShutdown = new Set<string>();
  readonly shutdownSettlements = new Map<string, string>();
  failWrites = false;
  constructor(readonly options: TeamOptions) {
    for (const actor of [options.lead, ...options.members]) {
      this.live.add(actor);
      this.mailboxes.set(actor, []);
      this.consumed.set(actor, 0);
    }
    if (options.directory) mkdirSync(options.directory, { recursive: true, mode: 0o700 });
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
    const data = teamInput(input);
    const value = data ? this.perform(actor, op, data) : reject('INVALID_INPUT');
    this.calls.push({ actor, op, input: structuredClone(input), value: structuredClone(value) });
    return value;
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
      return result ? (asJson({ ...result, messages: this.drain(actor) }) as TeamReply) : reject('INVALID_INPUT');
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
    // Durable append precedes acknowledgement and eligibility for delivery.
    try {
      if (this.options.directory)
        appendFileSync(
          join(this.options.directory, encodeURIComponent(target) + '.jsonl'),
          JSON.stringify(message) + '\n',
          { mode: 0o600 },
        );
    } catch {
      return { status: 'failed', code: 'MAILBOX_WRITE_FAILED' };
    }
    this.mailboxes.get(target)!.push(message);
    this.notices.push({ target, message });
    return { status: 'sent', target };
  }
  drain(actor: string) {
    const rows = this.mailboxes.get(actor) ?? [];
    const cursor = this.consumed.get(actor) ?? 0;
    this.consumed.set(actor, rows.length);
    return structuredClone(rows.slice(cursor));
  }
  hasUnread(actor: string) {
    return (this.mailboxes.get(actor)?.length ?? 0) > (this.consumed.get(actor) ?? 0);
  }
  retire(actor: string) {
    this.live.delete(actor);
    this.pendingShutdown.delete(actor);
    this.approvedShutdown.delete(actor);
    this.shutdownSettlements.delete(actor);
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
  private persist() {
    if (this.options.directory)
      writeFileSync(join(this.options.directory, 'tasks.json'), JSON.stringify(this.tasks), { mode: 0o600 });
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
