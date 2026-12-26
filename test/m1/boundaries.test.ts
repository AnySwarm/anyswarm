import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { dispatchTool, localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import type { Agent, AgentPort, Handle, Medium, Program, Status } from '../../src/contracts/sdk.js';
import { createHost } from '../../src/run/index.js';

const limits = {
  maxMembers: 2,
  maxConcurrent: 1,
  maxQueue: 2,
  maxSubscriptions: 2,
  maxActivations: 10,
  maxRedeliveries: 1,
  turnMs: 2000,
  deadlineMs: 5000,
};
const id = (requestId: string) => ({ requestId });

test('P02: a reentrant setup cannot create a second Run', async () => {
  const host = createHost({ profiles: {} });
  const again = Promise.withResolvers<Handle>();
  let count = 0;
  const p: Program<null> = {
    name: 'same',
    async setup() {
      if (++count === 1) again.resolve(host.start(p, null, limits, id('run')));
    },
  };
  const first = await host.start(p, null, limits, id('run'));
  assert.equal(first, await again.promise);
  assert.equal(count, 1);
  await first.stop(id('stop'));
});

test('A01: a script cannot reuse a port after returning, even before the next status poll', async () => {
  const leaked = Promise.withResolvers<AgentPort>();
  const provider = localProvider();
  const executor = scriptExecutor(port => {
    leaked.resolve(port);
  });
  const host = createHost({ profiles: { actor: { provider, executor } } });
  const handle = await host.start(
    {
      name: 'scope',
      async setup(env) {
        const a = await env.spawn({ name: 'a', profile: 'actor' }, id('actor'));
        await env.activate(a, null, id('seed'));
      },
    },
    null,
    limits,
    id('run'),
  );
  const port = await leaked.promise;
  await setImmediate();
  await assert.rejects(port.bindings(), { code: 'DENIED' });
  await handle.stop(id('stop'));
});

test('M05: an unconfirmed external write outlives disconnection and remains unresolved', async () => {
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const host = createHost({
    profiles: {},
    attached: {
      remote: () => ({
        capabilities: [],
        manifest: { write: { effect: 'write', topic: 'items' } },
        async invoke() {
          calls++;
          started.resolve();
          return new Promise<never>(() => {});
        },
        async disconnect() {},
      }),
    },
  });
  const handle = await host.start(
    {
      name: 'remote',
      async setup(env) {
        const m = await env.mount('remote', { adapter: 'remote', ownership: 'attached', config: {} }, id('mount'));
        await env.invoke(m, 'write', null, id('send'));
      },
    },
    null,
    limits,
    id('run'),
  );
  await started.promise;
  const { operationId } = await handle.lookup({ requestId: 'send' });
  await handle.stop(id('stop'));
  const report = await handle.result();
  assert.equal(report.resources, 'released');
  assert.deepEqual(report.unresolved, [operationId]);
  assert.equal((await handle.lookup({ operationId })).effect, 'unknown');
  const record = openRecord(await handle.exportRecord());
  assert.equal(record.verify().verdict, 'inconclusive');
  assert.deepEqual(record.report().unresolved, [operationId]);
  assert.equal(calls, 1);
});

test('R04: an attached adapter that fails manifest validation must still disconnect', async () => {
  let disconnections = 0;
  const host = createHost({
    profiles: {},
    attached: {
      invalid: () => ({
        capabilities: [],
        manifest: { write: { effect: 'write', topic: '' } },
        async invoke() {
          throw Error();
        },
        async disconnect() {
          disconnections++;
        },
      }),
    },
  });
  const handle = await host.start(
    {
      name: 'invalid',
      async setup(env) {
        await env.mount('bad', { adapter: 'invalid', ownership: 'attached', config: {} }, id('mount'));
      },
    },
    null,
    limits,
    id('run'),
  );
  assert.equal((await handle.result()).outcome, 'failed');
  assert.equal(disconnections, 1);
});

test('M05: revoking a grant in flight withholds the reply and preserves the external uncertainty', async () => {
  let agent: Agent;
  let medium: Medium;
  let calls = 0;
  const sent = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<Status>();
  const executor = scriptExecutor(async port => {
    try {
      await assert.rejects(port.invoke(medium, 'write', null, id('send')), { code: 'UNKNOWN' });
      observed.resolve(await port.lookup(id('send')));
    } catch (error) {
      observed.reject(error);
    }
  });
  const host = createHost({
    profiles: { writer: { provider: localProvider(), executor } },
    attached: {
      remote: () => ({
        capabilities: [],
        manifest: { write: { effect: 'write', topic: 'items' } },
        async invoke() {
          calls++;
          sent.resolve();
          await reply.promise;
          return { value: 'private remote reply', effect: 'committed' };
        },
        async disconnect() {},
      }),
    },
  });
  const handle = await host.start(
    {
      name: 'withdraw',
      async setup(env) {
        medium = await env.mount('remote', { adapter: 'remote', ownership: 'attached', config: {} }, id('medium'));
        agent = await env.spawn({ name: 'writer', profile: 'writer' }, id('member'));
        await env.bind(agent, medium, [{ topic: 'items', ops: ['write'] }], { requestId: 'grant', ifVersion: 0 });
        await env.activate(agent, null, id('activate'));
      },
      async controller(c) {
        await sent.promise;
        await c.bind(agent, medium, [], { requestId: 'revoke', ifVersion: 1 });
        reply.resolve();
      },
    },
    null,
    limits,
    id('run'),
  );
  const status = await Promise.race([
    observed.promise,
    handle.result().then(() => assert.fail('Agent did not receive the operation identity')),
  ]).finally(() => handle.stop(id('stop')));
  assert.equal(status.state, 'unknown');
  assert.equal(status.effect, 'unknown');
  const { operationId } = status;
  assert.equal((await handle.lookup({ operationId })).effect, 'unknown');
  assert.deepEqual((await handle.result()).unresolved, [operationId]);
  const record = openRecord(await handle.exportRecord());
  assert.ok([...record.history({ operationId, kind: 'effect.unknown' })].length);
  assert.equal(record.verify().verdict, 'inconclusive');
  assert.equal(calls, 1);
});

test('E05: private adapter exception codes do not escape through the JSON bridge or live facts', async () => {
  const secret = 'CANARY_PRIVATE_DRIVER_DETAIL';
  const responses: unknown[] = [];
  const executor = scriptExecutor(async port => {
    const [{ medium }] = await port.bindings();
    responses.push(
      await dispatchTool(
        port,
        JSON.stringify({
          method: 'invoke',
          args: [medium, 'write', null, id('bad')],
        }),
      ),
    );
    await port.invoke(medium, 'finish', null, id('done'));
  });
  const host = createHost({
    profiles: { writer: { provider: localProvider(), executor } },
    managed: {
      test: {
        manifest: { write: { effect: 'write', topic: 'work' }, finish: { effect: 'write', topic: 'work' } },
        run(tx, command) {
          if (command.op === 'write') throw Object.assign(Error(secret), { code: secret });
          return tx.append('work', null);
        },
      },
    },
  });
  const handle = await host.start(
    {
      name: 'private-error',
      async setup(env) {
        const medium = await env.mount('board', { adapter: 'test', ownership: 'owned', config: null }, id('mount'));
        const writer = await env.spawn({ name: 'writer', profile: 'writer' }, id('writer'));
        await env.bind(writer, medium, [{ topic: 'work', ops: ['write', 'finish'] }], { ...id('grant'), ifVersion: 0 });
        await env.finishOn({ medium, topic: 'work' }, id('finish'));
        await env.activate(writer, secret, id('begin'));
      },
    },
    null,
    limits,
    id('start'),
  );
  const { cursor } = await handle.snapshot();
  assert.equal((await handle.result()).outcome, 'completed');
  assert.equal(responses.length, 1);
  for await (const fact of handle.watch(handle.run, { after: cursor })) responses.push(fact);
  assert.ok(!JSON.stringify(responses).includes(secret));
  assert.ok(!new TextDecoder().decode(await handle.exportRecord()).includes(secret));
});
