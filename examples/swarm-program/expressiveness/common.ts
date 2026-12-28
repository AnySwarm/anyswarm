import { openRecord } from '@anyswarm/core/analysis';
import type { Action, ManagedDefinition } from '@anyswarm/core/adapters';
import type { AgentPort, Fact, Handle, Json, Medium, Report, SafetyEnvelope } from '@anyswarm/core/build';

export const request = (requestId: string) => ({ requestId });
export const initial = (requestId: string) => ({ requestId, ifVersion: 0 });
export const limits = (members: number, activations = members): SafetyEnvelope => ({
  maxMembers: members, maxConcurrent: members, maxQueue: members,
  maxActivations: activations, maxSubscriptions: 0, maxRedeliveries: 0,
  turnMs: 5_000, deadlineMs: 15_000,
});

export function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export function invalid(code: 'INVALID' | 'CONFLICT' | 'DENIED' | 'FULL'): never {
  throw Object.assign(Error(code), { code });
}

export function object(value: Json): Record<string, Json> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('INVALID');
  return value as Record<string, Json>;
}

export function text(value: Json | undefined, max = 4096): string {
  if (typeof value !== 'string' || !value || value.length > max) return invalid('INVALID');
  return value;
}

export function integer(value: Json | undefined, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < min || value > max)
    return invalid('INVALID');
  return value;
}

export interface MediumCall {
  subject: string;
  generation: number;
  op: string;
  input: Json;
  value: Json;
  operationId: string;
}

/** Optional private experiment trace. The callback does not participate in domain decisions. */
export function recordMedium(definition: ManagedDefinition, calls: MediumCall[]): ManagedDefinition {
  return {
    manifest: definition.manifest,
    run(tx, action: Action) {
      const value = definition.run(tx, action);
      calls.push(structuredClone({ subject: action.subject, generation: action.generation,
        op: action.op, input: action.input, value, operationId: action.operationId }));
      return value;
    },
  };
}

export async function bound(port: AgentPort, name: string): Promise<Medium> {
  const binding = (await port.bindings()).find(b => b.name === name);
  requireThat(binding, 'Missing ' + name + ' binding');
  return binding.medium;
}

export interface ExampleResult {
  report: Report;
  facts: readonly Fact[];
  verdict: 'consistent' | 'violated' | 'inconclusive';
}

export async function inspect(handle: Handle): Promise<ExampleResult> {
  const report = await handle.result();
  const record = openRecord(await handle.exportRecord());
  requireThat(report.execution === 'stopped', 'Execution has not stopped');
  requireThat(report.resources === 'released', 'Resources have not been released');
  requireThat(report.unresolved.length === 0, 'Unresolved effects');
  const verdict = record.verify().verdict;
  requireThat(verdict === 'consistent', 'Record is ' + verdict);
  return { report, facts: [...record.history()], verdict };
}

export class MemberFailure extends Error {
  constructor() { super('Member activation failed before operator cleanup'); }
}

/** An operator stop is separate from the member outcome, even if the failure
 * is older than the watch window or the last member has already exited. */
export async function stopWhenQuiet(handle: Handle): Promise<void> {
  for (;;) {
    const snap = await handle.snapshot();
    const state = snap.state as { failedActivations: number; quiescent: boolean; phase: string };
    if (state.failedActivations) {
      await handle.stop(request('failed-cleanup'));
      throw new MemberFailure();
    }
    if (state.phase === 'closed' || state.phase === 'closing') return;
    if (state.quiescent) {
      await handle.stop(request('operator-stop'));
      return;
    }
    try {
      for await (const fact of handle.watch(handle.run, { after: snap.cursor })) {
        if (['activation.failed', 'run.quiescent', 'run.closed'].includes(fact.kind)) break;
      }
    } catch (error) {
      if ((error as {code?:string}).code !== 'GAP') throw error;
    }
  }
}

export async function conflict(attempt: Promise<unknown>): Promise<void> {
  try { await attempt; } catch (error) {
    if ((error as { code?: string }).code === 'CONFLICT') return;
    throw error;
  }
  throw Error('Expected conflict');
}
