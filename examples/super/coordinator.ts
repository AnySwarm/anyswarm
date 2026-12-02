import { Buffer } from 'node:buffer';
import { defaults } from './config.js';
import type { Artifact, Delivery, Entry, Inbox } from './inbox.js';

export type Role = 'worker' | 'reviewer';
export type MemberResult = { summary: string; files?: Record<string, string> };
type Decision = { action: 'delegate' | 'start'; role: Role; text: string }
  | { action: 'ask' | 'reply'; text: string }
  | { action: 'wait' | 'stop'; member: string }
  | { action: 'steer'; member: string; text: string };
export interface ActiveMember {
  id: string;
  result: Promise<MemberResult>;
  steer(text: string): Promise<string>;
  stop(): Promise<string>;
}
export interface WorkSession {
  route(input: object): Promise<string>;
  start(role: Role, text: string, files: Record<string, string>): Promise<ActiveMember>;
  close(): Promise<void>;
}
export interface WorkBackend {
  open(entry: Entry, signal: AbortSignal): Promise<WorkSession>;
}
export type Baseline = { base: string; files: Record<string, string> };

export interface WorkProject {
  baseline(entry: Entry, signal: AbortSignal): Promise<Baseline>;
  export(entry: Entry, baseline: Baseline, files: Record<string, string>): Promise<Artifact | undefined>;
}

function decision(message: string): Decision {
  const json = JSON.parse(message.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  if (!json || typeof json !== 'object') throw new Error('Invalid Router response');
  const text = typeof json.text === 'string' && json.text.trim() && Buffer.byteLength(json.text) <= 8192;
  const member = typeof json.member === 'string' && json.member.length > 0 && json.member.length <= 128;
  if (text && (json.action === 'delegate' || json.action === 'start') && (json.role === 'worker' || json.role === 'reviewer')) return json;
  if (text && (json.action === 'ask' || json.action === 'reply')) return json;
  if (member && ((text && json.action === 'steer') || json.action === 'stop' || json.action === 'wait')) return json;
  throw new Error('Unsupported Router decision');
}

export function coordinate(inbox: Inbox, backend: WorkBackend, project: WorkProject, publish: boolean, changed: () => void) {
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let stopping = false;

  async function run(entry: Entry, signal: AbortSignal) {
    let session: WorkSession | undefined;
    let delivery: Delivery | undefined;
    try {
      session = await backend.open(entry, signal);
      let baseline: Baseline | undefined;
      let files: Record<string, string> | undefined;
      let feedback: object | undefined;
      let review: string | undefined;
      let member: { handle: ActiveMember; role: Role } | undefined;
      async function collect() {
        const active = member!;
        const result = await active.handle.result;
        member = undefined;
        const puts = result.files ?? {};
        if (Object.entries(puts).some(([path, text]) => !Object.hasOwn(files!, path) || Buffer.byteLength(text) > defaults.fileBytes)) {
          throw new Error('Worker changed a file outside the approved scope');
        }
        const changed = Object.keys(puts).filter(path => files![path] !== puts[path]);
        if (active.role === 'worker') {
          files = { ...files, ...puts };
          if (changed.length) review = undefined;
        } else review = result.summary.trim().slice(0, 1200);
        return { role: active.role, summary: result.summary.slice(0, 8192), changed };
      }
      for (let step = 0; step < defaults.maxTurns; step++) {
        signal.throwIfAborted();
        const route = decision(await session.route(step === 0 ? {
          issue: entry.job.thread, work: entry.job.id, message: entry.input.text,
          previousQuestion: entry.job.question, previousTurns: entry.history, previousChanges: Object.keys(entry.job.last?.files ?? {}),
        } : { work: entry.job.id, feedback, activeMember: member?.handle.id, remaining: defaults.maxTurns - step - 1 }));
        signal.throwIfAborted();
        if (route.action === 'delegate' || route.action === 'start') {
          if (member) { feedback = { error: 'Wait for or stop the active member first' }; continue; }
          baseline ??= await project.baseline(entry, signal);
          files ??= Object.fromEntries(Object.entries(baseline.files).map(([path, text]) =>
            [path, entry.job.last?.files[path] ?? text]));
          const handle = await session.start(route.role, route.text, files);
          member = { handle, role: route.role };
          feedback = route.action === 'delegate' ? await collect() : { started: handle.id, role: route.role };
          continue;
        }
        if ('member' in route) {
          if (!member || route.member !== member.handle.id) { feedback = { error: 'Invalid member for this work' }; continue; }
          if (route.action === 'wait') feedback = await collect();
          else if (route.action === 'steer') feedback = { steer: await member.handle.steer(route.text) };
          else {
            feedback = { stop: await member.handle.stop() };
            member = undefined;
          }
          continue;
        }
        if (member) { feedback = { error: 'Wait for or stop the active member before replying' }; continue; }
        const modified = baseline && files && Object.keys(files).some(path =>
          files![path] !== (entry.job.last?.files[path] ?? baseline!.files[path]));
        if (modified && !review) {
          feedback = { error: 'Delegate a read-only Reviewer to check the current edited files before asking or replying.' };
          continue;
        }
        const patch = modified ? await project.export(entry, baseline!, files!) : undefined;
        const artifact = patch && { ...patch, review };
        signal.throwIfAborted();
        if (route.action !== 'ask' && route.action !== 'reply') throw new Error('Invalid Router final action');
        delivery = {
          text: route.text, reply: 'queued', result: route.action === 'ask' ? 'waiting' : 'completed',
          ...(route.action === 'ask' && { question: route.text }),
          ...(artifact && { artifact, publish: publish ? 'queued' : 'approval' }),
        };
        break;
      }
      if (!delivery) throw new Error('Router did not finish within the action budget');
    } catch {
      if (!signal.aborted) {
        delivery = {
          text: 'Personal could not complete this request. Check the Run Trace or send a follow-up to retry.',
          reply: 'queued', result: 'failed',
        };
      }
    } finally {
      await session?.close().catch(() => {});
    }
    if (delivery && !signal.aborted) inbox.prepare(entry, delivery);
  }

  function dispatch() {
    if (stopping) return;
    while (active.size < defaults.maxWork) {
      const entry = inbox.claim([...active.keys()]);
      if (!entry) break;
      const controller = new AbortController();
      const done = run(entry, controller.signal).finally(() => {
        active.delete(entry.job.id);
        if (!stopping) dispatch();
        changed();
      });
      active.set(entry.job.id, { controller, done });
    }
  }
  return {
    dispatch,
    stopWork(id: string) {
      const changed = inbox.stop(id);
      active.get(id)?.controller.abort();
      return changed;
    },
    async close() {
      stopping = true;
      for (const item of active.values()) item.controller.abort();
      await Promise.allSettled([...active.values()].map(item => item.done));
    },
  };
}
