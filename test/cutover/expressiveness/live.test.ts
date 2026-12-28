import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createHost, defineSwarm, openRecord } from '@anyswarm/core';
import { localProvider } from '@anyswarm/core/adapters';
import { sessionProfile, type ExecutionEnvironment, type NativeInput, type NativeReply } from '@anyswarm/core/sessions';
import { exchangeTrial, liveLegion } from '../../../examples/swarm-program/expressiveness/live/board.js';
import type { Trial } from '../../../examples/swarm-program/expressiveness/live/trial.js';
import { stopWhenQuiet } from '../../../examples/swarm-program/expressiveness/common.js';
import { collectCalls } from '../../../benchmarks/expressiveness/checks/events.js';
import { verifyExchange, verifyLoop } from '../../../benchmarks/expressiveness/checks/board.js';
import type { Event, Evidence } from '../../../benchmarks/expressiveness/checks/types.js';

const fragments = ['73fb6c7c4b673ab8', 'b30da5611e0893a1', '0a5363e635365241', 'c2d6eed129d1285f'];
// Protocol-only decisions for CI. The deployment, capabilities, Run and receipts are real.
async function fixture(trial: Trial, size: number) {
  const sessions = new Map<string, string>();
  const events: Event[] = [];
  const files: Evidence['files'][number][] = [];
  const ready = Promise.withResolvers<void>();
  let originals = 0;
  let invocation = 0;
  const env: ExecutionEnvironment = {
    provider: localProvider(),
    async execute(lease, _, io) {
      const { prompt, tools, self }: NativeInput = JSON.parse(io.input);
      const old = sessions.get(self.id);
      const frame = async (value: unknown) => io.onLine(JSON.stringify(value));
      await frame({ type: 'session', sessionId: self.id, backend: 'codex', resumed: !!old });
      sessions.set(self.id, old ?? prompt);
      async function call(name: string, args = {}) {
        const raw = await frame({ type: 'call', id: String(invocation++), name, arguments: args });
        const result: NativeReply = JSON.parse(raw!);
        assert.ok(result.ok);
        return result.value;
      }
      let text = 'done';
      if (trial.program.name === 'legion') {
        const { phase, round } = JSON.parse(prompt);
        const values = JSON.parse(sessions.get(self.id)!).values;
        if (phase === 'work') text = String(values[round - 1]);
        if (phase === 'work' && tools.length) await call('board_write', { text: String(values[round - 1]) });
        if (phase === 'final') {
          const numbers = tools.length ? (await call('board_read') as { text: string }[]).map(x => Number(x.text)) : values;
          text = String(Math.max(...numbers));
        }
      } else if (!old) {
        await call('board_write', { text: prompt });
        if (++originals === size) ready.resolve();
        await ready.promise;
        const entries = await call('board_read') as { text: string }[];
        const combined = prompt + '+' + entries.find(x => x.text !== prompt)!.text;
        await call('board_write', { text: combined });
        if (trial.roles.peer.files) files.push({ agent: self.id, path: 'result.txt', content: combined });
      } else {
        const record = files.find(x => x.agent === self.id)!;
        text = createHash('sha256').update(record.content).digest('hex');
        files.push({ agent: self.id, path: 'receipt.txt', content: text });
      }
      await frame({ type: 'final', text });
      return 'settled';
    },
    async stop() { return 'stopped'; },
    async readFile() { throw new Error('No files in this test'); },
  };
  const role = trial.roles.peer;
  const profile = sessionProfile({ environment: env, tools: role.tools,
    settings: { model: 'fixture', effort: 'medium', apiKey: 'local', baseUrl: 'http://127.0.0.1/v1',
      backend: 'codex', workspace: role.workspace },
    observe: event => { events.push({ ...event, seq: events.length, at: Date.now(), role: 'peer' }); },
  });
  const host = createHost({ profiles: { peer: profile }, managed: trial.managed });
  const handle = await host.start(defineSwarm(trial.program), null, {
    ...trial.limits, deadlineMs: 5000, turnMs: 1500,
  }, { requestId: 'trial' });
  if (!trial.program.controller) await stopWhenQuiet(handle);
  const report = await handle.result();
  const record = openRecord(await handle.exportRecord());
  assert.equal(record.verify().verdict, 'consistent');
  assert.equal(report.resources, 'released');
  return { events, calls: collectCalls(events), files, facts: [...record.history()], report };
}

test('a real port projection requires a prior peer read even when the final string matches', async () => {
  const evidence = await fixture(exchangeTrial('board', fragments), 4);
  verifyExchange('board', evidence);
  const first = evidence.calls.find(c => c.name === 'board_read')!;
  const remaining = evidence.calls.filter(c => c !== first);
  assert.throws(() => verifyExchange('board', { ...evidence, calls: remaining }));
  const edited = structuredClone(evidence.events);
  edited.find(e => e.seq === first.replySeq)!.agent = edited.find(e => e.agent.id !== first.agent)!.agent;
  assert.throws(() => collectCalls(edited));
});

test('backend and environment checks require both the original files and the second turn', async () => {
  const evidence = await fixture(exchangeTrial('pair', fragments.slice(0,2)), 2);
  verifyExchange('pair', evidence);
  const mutated = structuredClone(evidence);
  mutated.files[0].content += 'x';
  assert.throws(() => verifyExchange('pair', mutated));
  assert.throws(() => verifyExchange('pair', { ...evidence, events: evidence.events.slice(0,-1) }));
});

for (const enabled of [true, false]) {
  test('Legion validates the same lifecycle with sharing ' + (enabled ? 'on' : 'off'), async () => {
    const evidence = await fixture(liveLegion(enabled), 3);
    verifyLoop(enabled, evidence);
    assert.throws(() => verifyLoop(!enabled, evidence));
    assert.throws(() => verifyLoop(enabled, { ...evidence, events: evidence.events.slice(0,-1) }));
  });
}
