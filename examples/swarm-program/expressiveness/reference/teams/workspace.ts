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
export type TeamReply = Record<string, any>;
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
    const value = this.perform(actor, op, input as Record<string, any>);
    this.calls.push({ actor, op, input: structuredClone(input), value: structuredClone(value) });
    return value;
  }
  private perform(actor: string, op: string, data: Record<string, any>): TeamReply {
    if (!this.live.has(actor)) return reject('NOT_LIVE');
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
      const task = (data.task ?? data) as { id: string; depends?: string[]; dependencies?: string[] };
      const depends = task.depends ?? task.dependencies ?? [];
      if (
        typeof task.id !== 'string' ||
        this.tasks.some((t) => t.id === task.id) ||
        depends.some((id) => !this.tasks.some((t) => t.id === id))
      )
        return reject('INVALID_TASK');
      const result: Task = { id: task.id, status: 'pending', owner: null, depends: [...depends] };
      this.tasks.push(result);
      this.persist();
      return { status: 'pending', task: task.id };
    }
    if (op === 'send')
      return this.append(
        actor,
        data.target ?? data.to,
        'message',
        typeof data.body === 'string' ? data.body : JSON.stringify(data.body),
      );
    if (op === 'checkpoint') return { ...data.toolResult, messages: this.drain(actor) };
    if (op === 'shutdown_request') {
      if (actor !== this.options.lead) return reject('DENIED');
      return this.append(actor, data.target, 'shutdown_request', data.reason ?? 'Please shut down when safe.');
    }
    if (op === 'shutdown_response') {
      this.append(
        actor,
        this.options.lead,
        'shutdown_response',
        JSON.stringify({ member: actor, approved: data.approve, reason: data.reason }),
      );
      return { member: actor, approved: data.approve, reason: data.reason };
    }
    const task = this.tasks.find((task) => task.id === (data.task ?? data.id));
    if (!task) return reject('UNKNOWN_TASK');
    const blocked = task.depends.some((id) => this.tasks.find((x) => x.id === id)?.status !== 'completed');
    if (op === 'assign') {
      if (actor !== this.options.lead || !this.live.has(data.actor)) return reject('DENIED');
      if (task.status !== 'pending' || (task.owner && task.owner !== data.actor)) return reject('OWNED');
      task.owner = data.actor;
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
      if (data.result !== undefined) task.result = data.result;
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
