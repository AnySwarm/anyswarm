import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm } from '../../src/build/index.js';
import { directoryProvider, processExecutor } from '../../src/process/index.js';
import { createHost, type Agent, type Controller } from '../../src/run/index.js';

export type CostConfig = { members: number; rounds: number };

type LeaseObservation = { state: string; session: boolean; writer: boolean; workspace: boolean };
type Turn = { member: number; round: number; requested: number; observed?: number };
const id = (requestId: string) => ({ requestId });

// Every activation starts a new command. The only persistent worker state is
// this per-lease marker. Check it before sending the first application RPC.
const command = `
const fs = require('node:fs');
const lines = require('node:readline').createInterface({ input: process.stdin });
lines.once('line', line => {
  const { self, cause, bindings } = JSON.parse(line);
  const round = cause.value;
  const marker = fs.existsSync('round') ? JSON.parse(fs.readFileSync('round', 'utf8')) : null;
  const previous = marker?.round ?? 0;
  if (previous !== round - 1 || (marker && marker.member !== self.id)) process.exit(2);
  fs.writeFileSync('round', JSON.stringify({ member: self.id, round }));
  console.log(JSON.stringify({ method: 'invoke', args: [
    bindings[0].medium, 'ping', { round, previous }, { requestId: 'probe-' + round }
  ] }));
  lines.once('line', response => process.exit(JSON.parse(response).ok ? 0 : 3));
});
`;

function inventory(root: string, agents: Agent[]): LeaseObservation[] {
  const db = new DatabaseSync(join(root, 'leases.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT owner, resource, state, session, writer FROM leases').all();
    assert.equal(rows.length, agents.length, 'Incomplete lease inventory');
    return agents.map(agent => {
      const row = rows.find(r => r.owner === JSON.stringify([agent.run, agent.id, agent.generation]));
      assert.ok(row && typeof row.resource === 'string' && /^[a-f0-9-]{36}$/.test(row.resource), 'Unknown lease');
      const workspace = !!lstatSync(join(root, row.resource), { throwIfNoEntry: false });
      return { state: String(row.state), session: row.session !== null, writer: row.writer !== null, workspace };
    });
  } finally {
    db.close();
  }
}

export function assertReleased(rows: LeaseObservation[], members: number) {
  assert.equal(rows.length, members, 'Incomplete lease inventory');
  for (const row of rows)
    assert.deepEqual(row, { state: 'released', session: false, writer: false, workspace: false }, 'Lease still live');
}

function distribution(values: number[]) {
  assert.ok(values.length > 0 && values.every(v => Number.isFinite(v) && v >= 0));
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.ceil(sorted.length * q) - 1];
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1), samples: values };
}

async function waitRound(admin: Controller, expected: number) {
  const { cursor, state } = await admin.snapshot();
  const { quiescent, dispatched } = state as { quiescent: boolean; dispatched: number };
  if (quiescent && dispatched === expected) return;
  for await (const event of admin.watch(admin.run, { after: cursor, signal: admin.signal })) {
    if (event.kind === 'run.quiescent') return;
  }
  throw Error('Run ended before all processes settled');
}

async function measure(root: string, directory: string, { members, rounds }: CostConfig) {
  const physical = directoryProvider({ root });
  const allocateMs: number[] = [];
  const provider: typeof physical = {
    ...physical,
    async allocate(...args) {
      const before = performance.now();
      const lease = await physical.allocate(...args);
      allocateMs.push(performance.now() - before);
      return lease;
    },
  };
  const executor = processExecutor({ root, command: process.execPath, args: ['-e', command] });
  const agents: Agent[] = [];
  const spawnMs: number[] = [];
  const batchMs: number[] = [];
  const turns: Turn[] = [];
  const start = performance.now();
  const now = () => performance.now() - start;
  let ready = 0;
  let finishing = 0;
  const host = createHost({
    directory, profiles: { process: { provider, executor } },
    attached: {
      probe: () => ({
        capabilities: [],
        manifest: { ping: { topic: 'activation', effect: 'read' } },
        async invoke(action) {
          const observed = now();
          const member = agents.findIndex(agent => agent.id === action.subject);
          const { round, previous } = action.input as { round: number; previous: number };
          const turn = turns.find(t => t.member === member && t.round === round);
          assert.ok(turn && turn.observed === undefined && previous === round - 1);
          turn.observed = observed;
          return { value: null, effect: 'none' };
        },
        async disconnect() {},
      }),
    },
  });
  const program = defineSwarm<null>({
    name: 'process-cost',
    async setup(env) {
      const medium = await env.mount('probe', { adapter: 'probe', ownership: 'attached', config: {} }, id('mount'));
      for (let i = 0; i < members; i++) {
        const before = now();
        const agent = await env.spawn({ name: 'worker-' + i, profile: 'process' }, id('spawn-' + i));
        spawnMs.push(now() - before);
        agents.push(agent);
        await env.bind(agent, medium, [{ topic: 'activation', ops: ['ping'] }], { requestId: 'grant-' + i, ifVersion: 0 });
      }
    },
    async controller(admin) {
      ready = now();
      for (let round = 1; round <= rounds; round++) {
        const before = now();
        await Promise.all(agents.map((agent, member) => {
          turns.push({ member, round, requested: now() });
          return admin.activate(agent, round, id('activate-' + member + '-' + round));
        }));
        await waitRound(admin, round * members);
        batchMs.push(now() - before);
        assert.ok(turns.every(t => t.observed !== undefined), 'Missing application RPC');
      }
      finishing = now();
      await admin.finish(null, id('finish'));
    },
  });
  const expected = members * rounds;
  const handle = await host.start(program, null, {
    maxMembers: members, maxConcurrent: members, maxQueue: members, maxSubscriptions: 0,
    maxActivations: expected, maxRedeliveries: 0, turnMs: 10_000, deadlineMs: 60_000,
  }, id('cost'));
  const result = await handle.result();
  const closed = now();
  const leases = inventory(root, agents);
  assert.equal(allocateMs.length, members);
  assertReleased(leases, members);
  assert.equal(result.outcome, 'completed');
  assert.equal(result.resources, 'released');
  assert.equal(result.execution, 'stopped');
  assert.deepEqual(result.unresolved, []);
  assert.equal((result.usage as { activations: number }).activations, expected);
  const record = openRecord(await handle.exportRecord());
  const count = (kind: string) => [...record.history({ kind })].length;
  const counts = {
    allocations: count('allocation.requested'), dispatched: count('activation.dispatched'),
    settled: count('activation.settled'), probes: count('medium.read'), released: count('resource.released'),
  };
  assert.deepEqual(counts, { allocations: members, dispatched: expected, settled: expected, probes: expected, released: members });
  assert.equal(record.verify().verdict, 'consistent');
  const latency = (first: boolean) => distribution(turns.filter(t => (t.round === 1) === first).map(t => {
    assert.ok(t.observed !== undefined);
    return t.observed - t.requested;
  }));
  return {
    counts, leases,
    ms: {
      setup: ready, allocate: distribution(allocateMs), spawn: distribution(spawnMs),
      firstActivation: latency(true), reusedActivation: latency(false),
      rounds: batchMs, cleanup: closed - finishing, total: closed,
    },
  };
}

export async function runCost(config: CostConfig) {
  if (![1, 4, 8].includes(config.members)) throw Error('Expected --members 1, 4 or 8');
  if (!Number.isInteger(config.rounds) || config.rounds < 2 || config.rounds > 5) throw Error('Expected --rounds 2 to 5');
  if (process.platform !== 'linux') throw Error('Process measurement requires Linux');
  const dir = mkdtempSync(join(tmpdir(), 'm4-process-'));
  try {
    return await measure(join(dir, 'leases'), join(dir, 'runs'), config);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
