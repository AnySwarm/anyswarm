// Trusted child of processExecutor. Only the scoped AgentPort protocol reaches
// stdout. The model gets the current input, never a capability or an RPC pipe.
import { createInterface } from 'node:readline';
import type { AgentPort, Page, Status } from '../contracts/sdk.js';
import type { CodexSessionOptions } from './index.js';
import { runTurn } from './turn.js';

type Context = Pick<AgentPort, 'self' | 'activation' | 'cause'> & {
  bindings: Awaited<ReturnType<AgentPort['bindings']>>;
};
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reader = lines[Symbol.asyncIterator]();

async function read<T>(): Promise<T> {
  const { done, value } = await reader.next();
  if (done) throw Error('Host disconnected');
  return JSON.parse(value);
}

async function call<T>(method: keyof AgentPort, ...args: unknown[]): Promise<T> {
  process.stdout.write(JSON.stringify({ method, args }) + '\n');
  const reply = await read<{ ok: true; value: T } | { ok: false; code: string }>();
  if (reply.ok) return reply.value;
  // A lookup is scoped to this actor. An absent request has no receipt.
  if (method === 'lookup' && reply.code === 'DENIED') return undefined as T;
  throw Error('Port command rejected');
}

async function main() {
  const options: Required<Pick<CodexSessionOptions, 'medium' | 'topic' | 'binary'>> &
    Pick<CodexSessionOptions, 'instructions' | 'model'> = JSON.parse(process.env.ANYSWARM_CODEX_SETTINGS!);
  delete process.env.ANYSWARM_CODEX_SETTINGS;
  const { self, activation, bindings, cause } = await read<Context>();
  const target = bindings.find(b => b.name === options.medium &&
    b.committedWrites.some(g => g.topic === options.topic && g.ops.includes('append')));
  if (!target) throw Error('Missing output grant');

  const wake = cause.kind === 'change' ? cause.wake : undefined;
  const page = wake && await call<Page>('changes', wake, { limit: 1 });
  const change = page?.items[0];
  if (wake && !change) throw Error('Missing change');
  const req = { requestId: change && wake
    ? 'codex-change-' + wake.subscription.id + '-' + change.id
    : 'codex-turn-' + activation.id };
  // Redelivery following a lost acknowledgement must not run the model again
  // once its output has a committed receipt.
  const previous = change && await call<Status | undefined>('lookup', req);
  if (previous && previous.effect !== 'committed') throw Error('Unresolved output');
  if (!previous) {
    const data = cause.kind === 'change' ? change!.data : cause.value;
    const output = await runTurn(self, options, typeof data === 'string' ? data : JSON.stringify(data));
    const result = await call<Awaited<ReturnType<AgentPort['invoke']>>>(
      'invoke', target.medium, 'append', { topic: options.topic, data: output }, req);
    if (result.effect !== 'committed') throw Error('Unverified output');
  }
  if (wake && page) await call('ack', wake.subscription, page.proof, { requestId: 'ack-' + activation.id });
}

try {
  await main();
} catch {
  // Raw provider diagnostics and model input must stay outside public records.
  process.exitCode = 1;
} finally {
  lines.close();
  process.stdin.destroy();
}
