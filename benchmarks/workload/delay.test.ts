// C14. A single immutable delivery traverses a local rule gate, message
// port, admission gate, loopback service and recipient. Intercept one real
// continuation each time. No inference about production queues follows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { attribute } from './causal.mjs';

const layers = [
  ['object.ready', 'policy.eligible', 'rule'],
  ['native.queued', 'native.begin', 'native.queue'],
  ['host.queued', 'host.accepted', 'host.admission'],
  ['service.begin', 'service.end', 'service'],
  ['recipient.presented', 'recipient.confirmed', 'recipient.confirmation'],
] as const;

for (const [, , target] of layers)
  test('C14 holds one local delivery at ' + target, { timeout: 5000 }, async () => {
    const item = {
      run: 'control',
      agent: 'writer',
      generation: 1,
      activation: 't1',
      operationId: '1',
      object: 'report',
      version: 'v1',
      recipient: 'reader',
      clock: 'process',
    };
    const { port1, port2 } = new MessageChannel();
    const blocked = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const events = new Map<string, object>();
    const now = () => Number(process.hrtime.bigint()) / 1e6;
    function mark(kind: string) {
      assert.ok(!events.has(kind));
      events.set(kind, { ...item, kind, id: kind, atMs: now() });
    }
    async function pass(index: number) {
      const [start, end, name] = layers[index];
      mark(start);
      if (target === name) {
        blocked.resolve();
        await release.promise;
      }
      mark(end);
    }
    let served = 0;
    const server = createServer(async (_req, res) => {
      served++;
      await pass(3);
      res.end(JSON.stringify(item));
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const delivery = (async () => {
        await pass(0);
        const input = once(port2, 'message');
        port1.postMessage(item);
        const [received] = await input;
        assert.deepEqual(received, item);
        await pass(1);
        await pass(2);
        const response = await fetch('http://127.0.0.1:' + address.port + '/', { redirect: 'error' });
        const presented = await response.json();
        await pass(4);
        return presented;
      })();
      await Promise.race([blocked.promise, delivery.then(() => assert.fail('gate was skipped'))]);
      const start = now();
      const [, end] = layers.find(([, , key]) => key === target)!;
      await sleep(10);
      assert.ok(!events.has(end));
      const held = now() - start;
      release.resolve();
      assert.deepEqual(await delivery, item);
      assert.equal(served, 1);
      for (const [a, b, key] of layers) {
        const result = attribute({ from: events.get(a), to: events.get(b) });
        assert.equal(result.layer, key);
        if (key === target) assert.ok(result.durationMs !== null && result.durationMs >= held && held > 0);
      }
      events.delete('native.queued');
      assert.equal(
        attribute({ from: events.get('native.queued'), to: events.get('native.begin') }).state,
        'unknown',
      );
    } finally {
      release.resolve();
      port1.close();
      port2.close();
      server.closeAllConnections();
      server.close();
    }
  });
