import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { localProvider } from '../../src/adapters/index.js';
import { createHost } from '../../src/run/index.js';
import { defineSwarm, type SafetyEnvelope } from '../../src/build/index.js';
import {
  createModelGateway,
  type GatewayOptions,
  type ModelGateway,
  type ModelScript,
  type Route,
} from '../../src/gateway/index.js';

export const id = (requestId: string) => ({ requestId });
export const limits: SafetyEnvelope = {
  maxMembers: 8,
  maxActivations: 64,
  maxConcurrent: 8,
  maxQueue: 16,
  maxSubscriptions: 8,
  maxRedeliveries: 1,
  deadlineMs: 15_000,
  turnMs: 8_000,
};

export async function until(ready: () => boolean, label: string) {
  const start = performance.now();
  while (!ready()) {
    if (performance.now() - start > 5000) assert.fail('Timed out waiting for ' + label);
    await wait(2);
  }
}

interface Call {
  operation: string;
  model: string;
  input: string;
  token: string | undefined;
  stream: boolean;
  socket: number;
  respond(body?: unknown, status?: number): void;
  loseReply(): void;
}

// Independent provider counts actual live work. Closing the client socket does
// not decrement this inventory. A test must explicitly complete the model work.
export async function endpoint(t: TestContext) {
  const calls: Call[] = [];
  const outstanding = new Set<string>();
  let peak = 0;
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const bytes of req) parts.push(bytes);
    const { input, model, stream } = JSON.parse(Buffer.concat(parts).toString());
    const operation = String(req.headers['idempotency-key']);
    outstanding.add(operation);
    peak = Math.max(peak, outstanding.size);
    calls.push({
      operation,
      model,
      input,
      stream,
      token: req.headers.authorization,
      socket: req.socket.remotePort!,
      respond(body = { result: 'PRIVATE_REPLY', usage: { total_tokens: 3 } }, status = 200) {
        outstanding.delete(operation);
        if (res.destroyed) return;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      },
      loseReply() {
        res.destroy();
      },
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/responses';
  t.after(async () => {
    const done = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await done;
  });
  const defaults: Route = { url, reserveUnits: 10, token: 'PRIVATE_TOKEN', model: 'model-A' };
  function pool(overrides: Partial<GatewayOptions> = {}, route: Partial<Route> = {}) {
    const gateway = createModelGateway({
      routes: { writer: { ...defaults, ...route }, reviewer: { ...defaults, model: 'model-B' } },
      maxConcurrent: 1,
      maxConcurrentPerRun: 1,
      maxQueued: 30,
      maxQueuedPerRun: 20,
      maxUnits: 1_000,
      maxUnitsPerRun: 500,
      maxOperations: 1_000,
      timeoutMs: 5_000,
      ...overrides,
    });
    t.after(() => gateway.close());
    return gateway;
  }
  return {
    url,
    calls,
    outstanding,
    pool,
    peak: () => peak,
    async call(index: number) {
      await until(() => calls.length > index, 'HTTP call ' + index);
      return calls[index];
    },
  };
}

// Each start creates a real, separate Host. Script assertion failures must make
// it back to node:test even if the Program handles a failed activation.
export async function member(
  t: TestContext,
  pool: ModelGateway,
  name: string,
  script: ModelScript,
  aliases?: string[],
) {
  const done = Promise.withResolvers<void>();
  const executor = pool.executor(async (...args) => {
    try {
      await script(...args);
      done.resolve();
    } catch (e) {
      done.reject(e);
      throw e;
    }
  }, aliases && { aliases });
  const program = defineSwarm({
    name,
    async setup(s) {
      const a = await s.spawn({ name, profile: 'member' }, id('member'));
      await s.activate(a, null, id('seed'));
    },
  });
  const host = createHost({ profiles: { member: { provider: localProvider(), executor } } });
  const handle = await host.start(program, null, limits, id('same-operator-key'));
  t.after(async () => {
    await handle.stop(id('stop'));
  });
  const result = Promise.race([
    done.promise,
    handle.result().then(async r => {
      if (r.outcome !== 'cancelled') assert.fail('Turn did not complete before ' + r.outcome);
      return done.promise;
    }),
  ]);
  void result.catch(() => {});
  return { handle, done: result };
}
