// Deterministic native-transport fixture. No real model or external request participates.
import { createHost, type HostOptions } from '@anyswarm/core/run';
import { localProvider, type Lease } from '@anyswarm/core/adapters';
import { sessionProfile, type ExecutionEnvironment, type NativeInput, type NativeReply, type SessionEvent } from '@anyswarm/core/sessions';
import type { Json } from '@anyswarm/core/build';
import { openRecord } from '@anyswarm/core/analysis';
import type { Trial } from '../../../examples/swarm-program/expressiveness/live/trial.js';
import type { Call, Event, Evidence } from '../../../benchmarks/expressiveness/checks/types.js';

export interface FixtureTurn {
  input: NativeInput;
  role: string;
  call(name: string, args?: Json): Promise<Json>;
}
export type FixtureAgent = (turn: FixtureTurn) => Promise<void>;

export async function runLiveFixture(trial: Trial, handlers: Record<string, FixtureAgent>): Promise<Evidence> {
  const events: Event[] = [];
  const calls: Call[] = [];
  let seq = 0;
  const pending = new Map<string, { event: Extract<SessionEvent,{type:'call'}>; seq: number }>();
  const threads = new Set<string>();
  const profiles: HostOptions['profiles'] = Object.fromEntries(Object.entries(trial.roles).map(([role, spec]) => {
    const provider = localProvider();
    const environment: ExecutionEnvironment = {
      provider,
      async execute(_lease: Lease, _command, io) {
        const input = JSON.parse(io.input) as NativeInput;
        const resumed = threads.has(input.self.id);
        threads.add(input.self.id);
        await io.onLine(JSON.stringify({ type: 'session', backend: 'codex', sessionId: 'fixture-' + input.self.id, resumed }));
        let id = 0;
        await handlers[role]({ input, role, async call(name, args = {}) {
          const result = await io.onLine(JSON.stringify({ type: 'call', id: 'call-' + (++id), name, arguments: args }));
          const reply = JSON.parse(result!) as NativeReply;
          if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
          return reply.value;
        } });
        await io.onLine(JSON.stringify({ type: 'final', text: 'Fixture turn ended' }));
        return 'settled';
      },
      async stop() { return 'stopped'; },
      async readFile() { throw Error('No filesystem in this transport fixture'); },
    };
    return [role, { ...sessionProfile({ environment, settings: {
      backend: 'codex', model: 'fixture', effort: 'medium', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture-only',
      workspace: spec.workspace, instructions: spec.instructions,
    }, tools: spec.tools, observe(event) {
      const key = 'id' in event ? JSON.stringify([event.agent.id,event.activation.id,event.id]) : '';
      const ordinal = ++seq;
      events.push({ ...event, seq: ordinal, at: Date.now(), role });
      if (event.type === 'call') pending.set(key, { event, seq: ordinal });
      if (event.type === 'result') {
        const request = pending.get(key)!;
        calls.push({ agent: event.agent.id, activation: event.activation.id, role,
          name: request.event.name, input: request.event.arguments, result: event.ok ? event.value : null,
          ...(!event.ok ? { code: event.code } : {}), ...('operationId' in event ? {operationId:event.operationId} : {}),
          ...('effect' in event ? {effect:event.effect} : {}), seq: request.seq, replySeq: ordinal });
      }
    } }), delegable: spec.delegable }];
  }));
  const host = createHost({ profiles, managed: trial.managed, attached: trial.attached });
  const handle = await host.start(trial.program, null, { ...trial.limits, turnMs: 5000, deadlineMs: 15000 }, { requestId: 'fixture' });
  const report = await handle.result();
  const record = openRecord(await handle.exportRecord());
  if (report.execution !== 'stopped' || report.resources !== 'released' || record.verify().verdict !== 'consistent')
    throw Error('Fixture did not close consistently');
  return { events, calls, facts: [...record.history()], files: [], report };
}
