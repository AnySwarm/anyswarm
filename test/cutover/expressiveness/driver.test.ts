import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { localProvider } from '@anyswarm/core/adapters';
import type { ExecutionEnvironment, NativeInput, NativeReply } from '@anyswarm/core/sessions';
import { lostReplyTrial } from '../../../examples/swarm-program/expressiveness/live/board.js';
import { runTrial } from '../../../benchmarks/expressiveness/driver.js';
import { audit } from '../../../benchmarks/expressiveness/checks/audit.js';
import { trialRoute, type RequestReceipt } from '../../../benchmarks/expressiveness/route.js';
import { verifyLostReply } from '../../../benchmarks/expressiveness/checks/board.js';

test('a dropped reply causes one replay with the original receipt, then two productive follow-ups', async t => {
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'local', status: 'completed', usage: { input_tokens: 2, output_tokens: 3 } }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const attempts: RequestReceipt[] = [];
  const route = await trialRoute({
    listen: '127.0.0.1', model: 'local', effort: 'medium', headers: {},
    upstream: 'http://127.0.0.1:' + (upstream.address() as AddressInfo).port + '/v1/responses',
    observe: entry => attempts.push(entry),
  });
  t.after(() => route.close());
  const prior = new Map<string, string>();
  const environment: ExecutionEnvironment = {
    provider: localProvider(),
    async execute(_lease, _cmd, io) {
      const { self, prompt, settings }: NativeInput = JSON.parse(io.input);
      const frame = (x: unknown) => io.onLine(JSON.stringify(x));
      const previous = prior.get(self.id);
      await frame({ type: 'session', backend: settings.backend, sessionId: self.id, resumed: !!previous });
      const ask = async (text: string) => {
        const res = await fetch(settings.baseUrl + '/responses', {
          method: 'POST', headers: { authorization: 'Bearer ' + settings.apiKey },
          body: JSON.stringify({ model: settings.model, input: text }),
        });
        assert.equal(res.status, 200);
        await res.text();
      };
      let next = 0;
      const call = async (name: string, args: object) => {
        const raw = await frame({ type: 'call', id: String(next++), name, arguments: args });
        await ask(raw!);
        return JSON.parse(raw!) as NativeReply;
      };
      await ask(prompt);
      if (!previous) {
        let answer = await call('board_write', { text: prompt });
        if (!answer.ok && answer.code === 'UNKNOWN') answer = await call('board_write', { text: prompt });
        assert.ok(answer.ok);
        const { operationId } = answer.value as { operationId: string };
        prior.set(self.id, operationId);
        await frame({ type: 'final', text: operationId });
      } else {
        await call('board_read', {});
        await call('board_write', { text: 'seen:' + previous });
        await frame({ type: 'final', text: 'done' });
      }
      return 'settled';
    },
    async stop() { return 'stopped'; },
    async readFile() { throw new Error('No files'); },
  };
  const result = await runTrial(lostReplyTrial(['b7fe34c97313d2fe', '9d5216267f64306e']), {
    route, environment, model: 'local', effort: 'medium', backend: 'codex', durationMs: 10000,
    dropFirstWriteReply: true,
  });
  assert.ok(result.dropped);
  const evidence = audit(result, attempts);
  verifyLostReply(evidence, result.dropped);
  const tampered = structuredClone(result);
  tampered.resources.pop();
  assert.throws(() => audit(tampered, attempts));
  assert.throws(() => audit(result, attempts.filter(a => a.activation !== attempts[0].activation)));
  assert.throws(() => verifyLostReply(evidence, 'wrong-operation'));
});
