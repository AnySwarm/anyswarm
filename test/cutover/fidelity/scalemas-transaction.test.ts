import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { bound, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { scaleMASTrial } from '../../../examples/swarm-program/expressiveness/reference/scalemas/program.js';

const message = { subtask: 'Test', artifact: 'test '.repeat(200), rationale: 'Source.', references: [] };

test('59 valid publications remain searchable and visitable through the shared transactional Medium', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'scalemas-capacity-'));
  const trial = scaleMASTrial({
    members: ['red', 'blue', 'green', 'gold'],
    resources: [],
    prompt: 'probe',
    autoSteps: false,
  });
  let publications = 0,
    searched = 0,
    visited = 0;
  const failures: string[] = [];
  const published = Promise.withResolvers<void>();
  const names = new Map<string, string>();
  const originalSetup = trial.program.setup;
  const program = {
    ...trial.program,
    async setup(s: Parameters<typeof originalSetup>[0], value: null) {
      await originalSetup(
        {
          ...s,
          async spawn(spec, req) {
            const agent = await s.spawn(spec, req);
            names.set(agent.id, spec.name!);
            return agent;
          },
        },
        value,
      );
    },
  };
  const executor = scriptExecutor(async (port) => {
    const knowledge = await bound(port, 'knowledge');
    if (names.get(port.self.id) === 'red') {
      try {
        for (let i = 0; i < 59; i++) {
          assert.equal(
            (await port.invoke(knowledge, 'publish_message', message, request('publish-' + i))).value &&
              trial.store.messages.length,
            i + 1,
          );
          publications++;
        }
      } catch (error) {
        failures.push(String((error as { code?: string }).code));
      } finally {
        published.resolve();
      }
    } else if (names.get(port.self.id) === 'blue') {
      await published.promise;
      try {
        const result = (
          await port.invoke(knowledge, 'search_datastore', { query: 'test' }, request('search'))
        ).value as { messages: { address: string }[] };
        searched = result.messages.length;
        const read = (
          await port.invoke(
            knowledge,
            'visit_messages',
            { addresses: [result.messages[0].address] },
            request('visit'),
          )
        ).value as { messages: unknown[] };
        visited = read.messages.length;
      } catch (error) {
        failures.push(String((error as { code?: string }).code));
      }
    }
  });
  try {
    const host = createHost({
      directory,
      managed: trial.managed,
      profiles: { peer: { provider: localProvider(), executor } },
    });
    const handle = await host.start(
      program,
      null,
      { ...trial.limits, turnMs: 10000, deadlineMs: 15000 },
      request('capacity'),
    );
    const report = await handle.result();
    assert.deepEqual(failures, []);
    assert.deepEqual([publications, searched, visited], [59, 8, 1]);
    assert.equal(report.resources, 'released');
    assert.equal(report.execution, 'stopped');
    assert.equal(trial.store.messages.length, 59);
    assert.deepEqual(trial.store.observe('counts'), {
      messages: 59,
      actions: { red: 59, blue: 2, green: 0, gold: 0 },
      steps: 0,
    });
    const db = new DatabaseSync(join(directory, report.runId, 'media.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM media_receipts').get()!.n, 61);
    } finally {
      db.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('citation writes roll back with the staged view and retry the same request once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'scalemas-rollback-'));
  const trial = scaleMASTrial({ members: ['red'], resources: [], prompt: 'probe', autoSteps: false });
  const retained = trial.store;
  const underlying = trial.managed.knowledge;
  let fail = true;
  const managed: ManagedDefinition = {
    ...underlying,
    run(tx, action) {
      const result = underlying.run(tx, action);
      if (
        fail &&
        action.op === 'publish_message' &&
        (action.input as { references: string[] }).references.length
      ) {
        fail = false;
        // Inspect the real transaction after its first cited record has been changed.
        assert.equal((tx.get('m0') as { weight: number }).weight, 0.3);
        throw Object.assign(Error('forced before commit'), { code: 'UNAVAILABLE' });
      }
      return result;
    },
  };
  const failures: unknown[] = [];
  let succeeded = false;
  const persisted = (run: string) => {
    const db = new DatabaseSync(join(directory, run, 'media.sqlite'), { readOnly: true });
    try {
      return {
        values: Object.fromEntries(
          (db.prepare('SELECT key, body FROM media_values').all() as { key: string; body: string }[]).map(
            (row) => [row.key, JSON.parse(row.body)],
          ),
        ),
        receipts: db.prepare('SELECT COUNT(*) AS n FROM media_receipts').get()!.n,
      };
    } finally {
      db.close();
    }
  };
  const executor = scriptExecutor(async (port) => {
    try {
      const knowledge = await bound(port, 'knowledge');
      await port.invoke(knowledge, 'publish_message', message, request('first'));
      const before = structuredClone({
        messages: retained.messages,
        actions: retained.actions,
        trace: retained.trace,
      });
      const disk = persisted(port.self.run);
      const citing = { ...message, references: ['m0'], rationale: 'm0: supports the observation' };
      let operation: string | undefined;
      try {
        await port.invoke(knowledge, 'publish_message', citing, request('same-logical-call'));
        assert.fail('injected transaction must fail');
      } catch (error) {
        assert.equal((error as { code: string }).code, 'UNAVAILABLE');
        operation = (error as { operationId: string }).operationId;
      }
      assert.deepEqual(
        { messages: retained.messages, actions: retained.actions, trace: retained.trace },
        before,
      );
      assert.deepEqual(persisted(port.self.run), disk);
      const recovered = await port.invoke(knowledge, 'publish_message', citing, request('same-logical-call'));
      assert.equal(recovered.operationId, operation);
      assert.deepEqual(recovered.value, { status: 'ok', address: 'm1' });
      assert.equal(retained.messages.length, 2);
      assert.equal(retained.messages[0].weight, 0.3);
      assert.equal(retained.actions.red, 2);
      assert.deepEqual(
        await port.invoke(knowledge, 'publish_message', citing, request('same-logical-call')),
        recovered,
      );
      assert.equal(retained.messages.length, 2);
      assert.equal(retained.messages[0].weight, 0.3);
      const rejected = await port.invoke(
        knowledge,
        'publish_message',
        { ...citing, references: ['missing'], rationale: 'missing: unavailable' },
        request('business-rejection'),
      );
      assert.equal((rejected.value as { status: string }).status, 'rejected');
      assert.equal(retained.actions.red, 3);
      assert.equal(retained.messages[0].weight, 0.3);
      const final = persisted(port.self.run);
      assert.equal(final.values.m0.weight, 0.3);
      assert.equal(final.values.metadata.count, 2);
      assert.equal(final.values['actions-red'], 3);
      assert.equal(final.receipts, 3);
      succeeded = true;
    } catch (error) {
      failures.push(error);
    }
  });
  try {
    const host = createHost({
      directory,
      managed: { ...trial.managed, knowledge: managed },
      profiles: { peer: { provider: localProvider(), executor } },
    });
    const handle = await host.start(
      trial.program,
      null,
      { ...trial.limits, turnMs: 10000, deadlineMs: 15000 },
      request('rollback'),
    );
    const report = await handle.result();
    assert.deepEqual(failures, []);
    assert.equal(succeeded, true);
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'released');
    assert.deepEqual(report.unresolved, []);
    assert.equal(retained, trial.store);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('24 rotated corpus rounds retain 336 receipts and independently ordered results', async () => {
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { resolve } = await import('node:path');
  const { run } = await import('../../../benchmarks/fidelity/candidate/S.js');
  const { verifyScaleHistory } = await import('../../../benchmarks/fidelity/verify/scale-history.js');
  const input = JSON.parse(readFileSync('benchmarks/fidelity/cases/S05/corpus.json', 'utf8'));
  const expected = JSON.parse(
    execFileSync(
      'python3',
      [
        '-I',
        '-B',
        '-c',
        'import sys,json;sys.path.insert(0,sys.argv[1]);from scalemas.rules import execute;events,raw=execute(json.load(sys.stdin));json.dump(events,sys.stdout)',
        resolve('benchmarks/fidelity/reference'),
      ],
      { input: JSON.stringify(input), encoding: 'utf8' },
    ),
  );
  const work = await mkdtemp(join(tmpdir(), 'scalemas-long-corpus-'));
  try {
    const result = await run({
      id: 'S05',
      vector: 'corpus',
      input,
      work,
      seed: 'repeatable',
      variant: 'default',
    });
    assert.deepEqual(result.events, expected);
    const check = (ok: unknown, key: string) => {
      assert.ok(ok, key);
    };
    verifyScaleHistory(input, result, check);
    const changed = structuredClone(result);
    changed.raw.receipts.pop();
    assert.throws(() => verifyScaleHistory(input, changed, check), /commits/);
    const weighted = structuredClone(result);
    (weighted.raw as { storage: { messages: { weight: number }[] } }).storage.messages[2].weight = 0.51;
    assert.throws(() => verifyScaleHistory(input, weighted, check), /commits/);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('the rollback corpus records actual committed state and detects a leaked weight', async () => {
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { resolve } = await import('node:path');
  const { run } = await import('../../../benchmarks/fidelity/candidate/S.js');
  const { verifyScaleRollback } = await import('../../../benchmarks/fidelity/verify/scale-history.js');
  const all = JSON.parse(readFileSync('benchmarks/fidelity/cases/S.json', 'utf8'));
  const input = all
    .find((row: { id: string }) => row.id === 'S04')
    .vectors.find((v: { name: string }) => v.name === 'transaction-rollback').input;
  const expected = JSON.parse(
    execFileSync(
      'python3',
      [
        '-I',
        '-B',
        '-c',
        'import sys,json;sys.path.insert(0,sys.argv[1]);from scalemas.rules import execute;events,raw=execute(json.load(sys.stdin));json.dump(events,sys.stdout)',
        resolve('benchmarks/fidelity/reference'),
      ],
      { input: JSON.stringify(input), encoding: 'utf8' },
    ),
  );
  const work = await mkdtemp(join(tmpdir(), 'scalemas-transaction-corpus-'));
  try {
    const result = await run({
      id: 'S04',
      vector: 'transaction-rollback',
      input,
      work,
      seed: 'repeatable',
      variant: 'default',
    });
    assert.deepEqual(result.events, expected);
    const check = (ok: unknown, key: string) => assert.ok(ok, key);
    verifyScaleRollback(result, check);
    const changed = structuredClone(result);
    const raw = changed.raw as unknown as {
      snapshots: { rolledBack: { memory: { messages: { weight: number }[] } } };
    };
    raw.snapshots.rolledBack.memory.messages[0].weight = 0.3;
    assert.throws(() => verifyScaleRollback(changed, check), /recovery/);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
