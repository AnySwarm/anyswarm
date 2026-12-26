// Explicit private-server probe, never selected by the automated *.test.js glob.
// Supply an approved synchronous endpoint, prompt and provider-enforced cap.
import { localProvider } from '../../src/adapters/index.js';
import { defineSwarm, type Json } from '../../src/build/index.js';
import { createModelGateway } from '../../src/gateway/index.js';
import { createHost } from '../../src/run/index.js';

function required(name: string): string {
  const value = process.env['ANYSWARM_M3_' + name];
  if (!value) throw Error('Missing ANYSWARM_M3_' + name);
  return value;
}

function object(value: Json): value is Record<string, Json> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A generic metered HTTP reply can settle usage without proving this condition.
function hasText(value: Json): boolean {
  if (!object(value) || value.status !== 'completed' || !Array.isArray(value.output)) return false;
  return value.output.some((message: Json) =>
    object(message) && message.type === 'message' && message.role === 'assistant' &&
    Array.isArray(message.content) && message.content.some((part: Json) =>
      object(part) && part.type === 'output_text' && typeof part.text === 'string' && part.text.trim().length > 0,
    ),
  );
}

if (process.env.ANYSWARM_M3_LIVE !== '1') throw Error('Set ANYSWARM_M3_LIVE=1 only for an approved private probe');
const reserve = Number(required('RESERVE'));
const input = required('INPUT');
const maxOutput = Number(required('MAX_OUTPUT'));
if (!Number.isSafeInteger(maxOutput) || maxOutput < 1 || maxOutput > reserve) throw Error('Invalid output cap');
const pool = createModelGateway({
  routes: {
    live: {
      url: required('URL'),
      model: required('MODEL'),
      token: process.env.ANYSWARM_M3_TOKEN,
      reserveUnits: reserve,
    },
  },
  maxConcurrent: 1,
  maxConcurrentPerRun: 1,
  maxQueued: 1,
  maxQueuedPerRun: 1,
  maxUnits: reserve,
  maxUnitsPerRun: reserve,
  maxOperations: 1,
  timeoutMs: 40_000,
});
let terminalText = false;
const executor = pool.executor(async (port, model) => {
  const reply = await model.request('live', { input, max_output_tokens: maxOutput }, { requestId: 'probe' });
  terminalText = hasText(reply.value);
  if (!terminalText || !reply.units || reply.units > reserve) throw Error('Invalid probe response');
  const [out] = await port.bindings();
  await port.invoke(out.medium, 'append', { topic: 'done', data: reply.operationId }, { requestId: 'finish' });
});
const program = defineSwarm({
  name: 'private-gateway-probe',
  async setup(s) {
    const m = await s.mount(
      'out',
      { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['done'] } },
      { requestId: 'mount' },
    );
    const a = await s.spawn({ name: 'member', profile: 'member' }, { requestId: 'spawn' });
    await s.bind(a, m, [{ topic: 'done', ops: ['append'] }], { requestId: 'bind', ifVersion: 0 });
    await s.finishOn({ medium: m, topic: 'done' }, { requestId: 'finish' });
    await s.activate(a, null, { requestId: 'activate' });
  },
  async controller(admin) {
    // One turn, no redelivery. If it drains without a terminal commit, fail
    // promptly while keeping any unknown HTTP operation on the gateway ledger.
    const { cursor, state } = await admin.snapshot();
    if ((state as { quiescent: boolean }).quiescent) throw Error('No terminal commit');
    for await (const fact of admin.watch(admin.run, { after: cursor, signal: admin.signal })) {
      if (fact.kind === 'run.quiescent') throw Error('No terminal commit');
    }
  },
});
const host = createHost({ profiles: { member: { provider: localProvider(), executor } } });
const handle = await host.start(
  program,
  null,
  {
    maxMembers: 1,
    maxActivations: 1,
    maxConcurrent: 1,
    maxQueue: 1,
    maxSubscriptions: 0,
    maxRedeliveries: 0,
    turnMs: 45_000,
    deadlineMs: 50_000,
  },
  { requestId: 'live' },
);
const report = await handle.result();
pool.close();
const result = pool.view.snapshot();
const { totals, breached } = result;
console.log(
  JSON.stringify({
    outcome: report.outcome,
    resources: report.resources,
    execution: report.execution,
    terminalText,
    totals,
    breached,
    attempts: pool.view.changes(0).events,
  }),
);
if (
  report.outcome !== 'completed' ||
  report.resources !== 'released' ||
  report.execution !== 'stopped' ||
  !terminalText ||
  totals.chargedUnits <= 0 ||
  totals.dispatched !== 1 ||
  totals.reservedUnits ||
  totals.unknown ||
  totals.unmetered ||
  breached
)
  process.exitCode = 1;
