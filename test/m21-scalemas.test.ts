import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '@anyswarm/core/run';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
type Profile = Parameters<typeof createHost>[0]['profiles'][string];
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { sessionProfile } from '@anyswarm/core/sessions';
import { scaleMASTrial, scaleMASTools } from '../examples/swarm-program/expressiveness/reference/scalemas/program.js';

async function runTrial(trial: ReturnType<typeof scaleMASTrial>, profile: Profile) {
  const directory = await mkdtemp(join(tmpdir(), 'm21-scale-'));
  try {
    const host = createHost({ directory, profiles: { peer: profile } });
    const handle = await host.start(trial.program, null, { ...trial.limits, turnMs: 3000, deadlineMs: 5000 }, { requestId: 'scale' });
    return await handle.result();
  } finally { await rm(directory, { recursive: true, force: true }); }
}

// Public seams: migrated Trial through the real Host and native tool request/reply.
// Existing fidelity tests retain the independent store/transaction denominator.
test('ScaleMAS declares its own media and preserves concurrent symmetric native tools', async () => {
  const trial = scaleMASTrial({ members: ['red', 'blue'], resources: [{ address: 'source', text: '1998' }], prompt: 'same investigation' });
  const redEntered = Promise.withResolvers<void>();
  const blueFinished = Promise.withResolvers<void>();
  const frames: { tools: unknown; prompt: unknown }[] = [];
  const calls: { ok: boolean }[] = [];
  let index = 0;
  const profile = sessionProfile({
    command: { command: 'fixture' },
    settings: { backend: 'fixture', model: 'local', workspace: 'tools-only', effort: 'medium', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture-only' },
    environment: {
      provider: localProvider(),
      async execute(_lease, _command, io) {
        const who = index++;
        const frame = JSON.parse(io.input);
        frames.push({ tools: frame.tools, prompt: frame.prompt });
        await io.onLine(JSON.stringify({ type: 'session', backend: 'fixture', sessionId: 'peer-' + who, resumed: false }));
        if (who === 0) { redEntered.resolve(); await blueFinished.promise; }
        else {
          await redEntered.promise;
          for (const [name, args] of [
            ['resources_inspect_resource', { address: 'source' }],
            ['knowledge_publish_message', { subtask: 'year', artifact: '1998', rationale: 'source: identifies the year', references: ['source'] }],
            ['knowledge_search_datastore', { query: 'year' }],
          ] as const) {
            const reply = await io.onLine(JSON.stringify({ type: 'call', id: name, name, arguments: args }));
            calls.push(JSON.parse(reply!));
          }
          blueFinished.resolve();
        }
        await io.onLine(JSON.stringify({ type: 'final', text: 'done' }));
        return 'settled';
      },
      async stop() { return 'stopped'; },
      async readFile() { throw Error('unused'); },
    },
  });
  const report = await runTrial(trial, profile);
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], frames[1]);
  assert.deepEqual((frames[0].tools as { name: string }[]).map(t => t.name).sort(), scaleMASTools.map(t => t.name).sort());
  assert.equal(calls.length, 3);
  assert.ok(calls.every((r) => r.ok));
  assert.equal(trial.store.messages.length, 1);
  assert.equal(trial.store.groupStep, 2);
  assert.equal(trial.store.messages[0].weight, 0);
  assert.deepEqual(Object.values(trial.store.actions).sort(), [0, 3]);
  assert.doesNotMatch(JSON.stringify(calls), /"author"|"weight"|"score"/);
});

test('manual ScaleMAS group boundaries never advance on initial turn completion', async () => {
  const names: string[] = [];
  const trial = scaleMASTrial({ members: ['one', 'two'], resources: [], prompt: 'probe', autoSteps: false, onMember: (name) => { names.push(name); } });
  const report = await runTrial(trial, { provider: localProvider(), executor: scriptExecutor(() => {}) });
  assert.equal(report.outcome, 'completed');
  assert.deepEqual(names, ['one', 'two']);
  assert.equal(trial.store.groupStep, 0);
  trial.store.step();
  assert.equal(trial.store.groupStep, 1);
  assert.equal(report.resources, 'released');
});

test('a failed initial investigator cannot advance an automatic group step', async () => {
  const trial = scaleMASTrial({ members: ['one'], resources: [], prompt: 'probe' });
  const report = await runTrial(trial, {
    provider: localProvider(),
    executor: scriptExecutor(() => { throw Error('investigation failed'); }),
  });
  assert.equal(report.outcome, 'failed');
  assert.equal(trial.store.groupStep, 0);
  assert.equal(report.resources, 'released');
});
