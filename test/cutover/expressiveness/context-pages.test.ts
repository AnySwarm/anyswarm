import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineSwarm, type Agent } from '@anyswarm/core/build';
import { agenshContext, agenshOps, type AgenshMessage, type PublicContext } from '../../../examples/swarm-program/expressiveness/agensh.js';
import { contextTools } from '../../../examples/swarm-program/expressiveness/live/continuous.js';
import { initial, limits, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { runLiveFixture } from './live-fixture.js';

test('Agensh tools page private messages without exposing another inbox or losing the handoff', async () => {
  let sender: Agent, receiver: Agent;
  const conversation: AgenshMessage[] = [];
  const failures: unknown[] = [];
  const evidence = await runLiveFixture({
    managed: { context: agenshContext },
    roles: { member: { instructions: 'Exercise context pages', workspace: 'tools-only', tools: contextTools } },
    limits: limits(2, 3),
    program: defineSwarm<null>({
      name: 'context-pages',
      async setup(s) {
        const medium = await s.mount('context', { ownership: 'owned', adapter: 'context', config: {} }, request('mount'));
        sender = await s.spawn({ name: 'sender', profile: 'member' }, request('sender'));
        receiver = await s.spawn({ name: 'receiver', profile: 'member' }, request('receiver'));
        for (const a of [sender, receiver]) await s.bind(a, medium, [{ topic: 'state', ops: agenshOps }], initial(a.id));
        await s.activate(receiver, 'join', request('join'));
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        let n = 0;
        for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (event.kind !== 'activation.settled') continue;
          if (++n === 1) await c.activate(sender, 'send', request('send'));
          else if (n === 2) await c.activate(receiver, 'check', request('check'));
          else return c.finish(null, request('done'));
        }
      },
    }),
  }, { async member({ input, call }) {
    try {
      if (input.prompt === 'join') {
        await call('context_claim', { task: 'docs' });
      } else if (input.prompt === 'send') {
        await call('context_suggest', { id: 'edit', task: 'docs', body: 'revise' });
        for (let i = 0; i < 12; i++) {
          conversation.push(await call('context_send', { to: receiver.id, body: i + '例'.repeat(3900) }) as AgenshMessage);
        }
        const foreign = { before: conversation[5].id };
        await assert.rejects(call('context_inbox', foreign), { code: 'INVALID' });
        await assert.rejects(call('context_inspect', foreign), { code: 'INVALID' });
        await call('context_publish', { commit: 'checkpoint', summary: 'old' });
        await call('context_retire', { checkpoint: 'checkpoint', reason: 'done' });
        await assert.rejects(call('context_send', { to: receiver.id, body: 'late' }), { code: 'DENIED' });
      } else {
        const received: AgenshMessage[] = [];
        for (let i = 0; i <= conversation.length; i++) {
          const page = await call('context_inbox', i ? { before: received[0].id } : {}) as AgenshMessage[];
          if (!page.length) break;
          assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 65536);
          received.unshift(...page);
        }
        assert.deepEqual(received, conversation);
        for (let i = 0; i < 12; i++) await call('context_publish', { commit: String(i), summary: '文'.repeat(3900) });
        const latest = await call('context_inspect') as PublicContext;
        assert.ok(latest.older);
        assert.equal(latest.retirements[0].checkpoint, 'checkpoint');
        assert.equal(latest.suggestions.length, 0);
        await call('context_accept', { id: 'edit' });
        await assert.rejects(call('context_accept', { id: 'edit' }), { code: 'CONFLICT' });
        await assert.rejects(call('context_suggest', { id: 'edit', task: 'docs', body: 'duplicate' }), { code: 'CONFLICT' });
        await assert.rejects(call('context_retire', { checkpoint: 'checkpoint', reason: 'foreign' }), { code: 'CONFLICT' });
        for (const name of ['context_inspect', 'context_inbox']) {
          const schema = input.tools.find(tool => tool.name === name)!.inputSchema;
          assert.ok(schema && typeof schema === 'object' && 'properties' in schema);
          assert.deepEqual(schema.properties, { before: { type: 'string' } });
          assert.deepEqual(schema.required, []);
        }
      }
    } catch (error) { failures.push(error); }
  } });
  assert.deepEqual(failures, []);
  assert.equal(evidence.report.outcome, 'completed');
});
