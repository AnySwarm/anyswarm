import { join } from 'node:path';
import { defineSwarm, type Json, type ObservationCursor } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { sessionProfile, localWorktree, type SessionEvent } from '@anyswarm/core/sessions';
import {
  ScaleMASStore,
  scaleMASOps,
} from '../../../../examples/swarm-program/expressiveness/reference/scalemas/store.js';
import {
  scaleMASTools,
  scaleMASInstructions,
} from '../../../../examples/swarm-program/expressiveness/reference/scalemas/program.js';
import { initial, request } from '../../../../examples/swarm-program/expressiveness/common.js';
import { controlledResponses, replies } from '../loopback.js';

/** Observe actual native follow-up requests after both anonymous read routes.
 * The test observer never enters tool results or the model's input. */
export async function nativeReadProbe(store: ScaleMASStore, work: string) {
  const binary = process.env.FIDELITY_CODEX;
  if (!binary) return { blocked: 'Set FIDELITY_CODEX to an isolated installed native Codex executable' };
  const native: SessionEvent[] = [];
  const endpoint = await controlledResponses(
    (body) => {
      const outputs = replies(body);
      if (outputs.length === 0)
        return { name: 'knowledge_search_datastore', args: { query: 'primary archive evidence' } };
      if (outputs.length === 1) return { name: 'knowledge_visit_messages', args: { addresses: ['m0'] } };
      return 'Inspected the anonymous publication and its evidence links.';
    },
    6,
    false,
  );
  let after: ObservationCursor;
  const profile = sessionProfile({
    environment: localWorktree({ root: join(work, 'native-leases') }),
    settings: {
      backend: 'codex',
      model: 'fidelity-controlled',
      effort: 'medium',
      apiKey: 'local-controlled-only',
      baseUrl: endpoint.baseUrl,
      workspace: 'tools-only',
      binary,
      instructions: scaleMASInstructions,
    },
    tools: scaleMASTools.filter((tool) => tool.name !== 'resources_inspect_resource'),
    observe: (event) => native.push(event),
  });
  const host = createHost({
    profiles: { peer: profile },
    attached: {
      knowledge: () => ({
        capabilities: [],
        manifest: Object.fromEntries(scaleMASOps.map((op) => [op, { topic: 'state', effect: 'write' as const }])),
        async invoke(action) {
          return {
            value: store.call([...store.active][0], action.op, action.input) as Json,
            effect: 'unverified',
          };
        },
        async disconnect() {},
      }),
    },
  });
  const program = defineSwarm<null>({
    name: 'scalemas-native-anonymity',
    async setup(s) {
      const knowledge = await s.mount(
        'knowledge',
        { ownership: 'attached', adapter: 'knowledge', config: {} },
        request('knowledge'),
      );
      const member = await s.spawn({ name: 'reader', profile: 'peer' }, request('reader'));
      await s.bind(member, knowledge, [{ topic: 'state', ops: scaleMASOps }], initial('knowledge-reader'));
      after = (await s.snapshot()).cursor;
      await s.activate(
        member,
        'Search primary archive evidence and visit m0. Report what the anonymous records say.',
        request('start'),
      );
    },
    async controller(c) {
      for await (const fact of c.watch(c.run, { after, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Native ScaleMAS reader failed');
        if (fact.kind === 'activation.settled') return c.finish({ reads: 2 }, request('done'));
      }
    },
  });
  const handle = await host.start(
    program,
    null,
    {
      maxMembers: 1,
      maxConcurrent: 1,
      maxQueue: 1,
      maxActivations: 1,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
      turnMs: 30_000,
      deadlineMs: 45_000,
    },
    request('native-read'),
  );
  try {
    const report = await handle.result();
    const delivered = endpoint.trace.requests.flatMap((body) => replies(body)).map((output) => output.value);
    if (delivered.length < 2 || endpoint.trace.errors.length)
      throw Error(
        'Native datastore reads did not arrive: ' + JSON.stringify({ native, endpoint: endpoint.trace, report }),
      );
    const serialized = JSON.stringify(delivered);
    if (/"(?:author|weight|score|relevance|citations)"\s*:/.test(serialized))
      throw Error('Private datastore metadata reached native model input');
    if (report.resources !== 'released' || report.execution !== 'stopped')
      throw Error('Native reader did not release resources');
    return {
      raw: { requests: endpoint.trace, native, report, delivered },
      record: Buffer.from(await handle.exportRecord()).toString('utf8'),
    };
  } finally {
    await handle.stop(request('cleanup'));
    await endpoint.close();
  }
}
