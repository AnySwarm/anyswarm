import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { openRecord } from '@anyswarm/core/analysis';
import {
  autonomousProgram,
  type Generation,
} from '../../../examples/swarm-program/expressiveness/reference/agensh/autonomous.js';
import { RunClock } from '../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
test('four seats share one deadline and a declared retirement creates a fresh admitted member', async () => {
  const realStart = Date.now(),
    started = 1000000,
    now = () => started + (Date.now() - realStart) * 10000,
    clock = new RunClock(started, 3600000),
    identities = new Map<string, Generation>(),
    retired = new Set<string>(),
    observations: Record<string, unknown>[] = [],
    runs: string[] = [];
  const topology = autonomousProgram({
    clock,
    now,
    tickMs: 1,
    staggerMs: 0,
    initial: Array.from({ length: 4 }, (_, i) => ({
      slot: 'slot' + i,
      account: 'slot' + i + '-g1',
      generation: 1,
      profile: 'peer',
      kickoff: 'Choose work',
    })),
    onMember(member, identity) {
      identities.set(member.id, identity);
    },
    retired: async (identity) => retired.has(identity.account),
    replace: async (identity, _request, at) => ({
      ...identity,
      account: identity.slot + '-g2',
      generation: 2,
      kickoff: 'Read only public state',
      admittedAt: at,
    }),
    dispatch: async () => {},
    observe: (event) => observations.push(event),
    freeze: async () => ({ head: 'frozen-public-head' }),
  });
  const executor = scriptExecutor(async (port) => {
    const identity = identities.get(port.self.id)!;
    runs.push(identity.account);
    if (identity.slot === 'slot0' && identity.generation === 1) retired.add(identity.account);
  });
  const host = createHost({
    profiles: { peer: { provider: localProvider(), executor } },
    attached: {
      context: () => ({
        capabilities: [],
        manifest: {
          publish: { topic: 'state', effect: 'write' },
          read: { topic: 'state', effect: 'read' },
          snapshot: { topic: 'state', effect: 'read' },
          history: { topic: 'state', effect: 'read' },
          render: { topic: 'state', effect: 'read' },
          grep: { topic: 'state', effect: 'read' },
          unfold: { topic: 'state', effect: 'read' },
          retire: { topic: 'state', effect: 'write' },
        },
        invoke: async () => ({ value: null, effect: 'none' }),
        disconnect: async () => {},
      }),
    },
  });
  const handle = await host.start(
    topology.program,
    null,
    {
      maxMembers: 4,
      maxConcurrent: 4,
      maxQueue: 4,
      maxActivations: 12,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
      turnMs: 1000,
      deadlineMs: 2000,
    },
    { requestId: 'autonomous' },
  );
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.deepEqual(runs.sort(), ['slot0-g1', 'slot0-g2', 'slot1-g1', 'slot2-g1', 'slot3-g1']);
  assert.equal(new Set(identities.keys()).size, 5);
  assert.equal(observations.filter((e) => e.kind === 'member.replaced').length, 1);
  assert.equal(observations.filter((e) => e.kind === 'deadline.frozen').length, 1);
  assert.equal(openRecord(await handle.exportRecord()).verify().verdict, 'consistent');
});
