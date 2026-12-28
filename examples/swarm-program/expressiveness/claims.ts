import { join } from "node:path";
import { defineSwarm, type Agent } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { bound, initial, inspect, invalid, limits, request, requireThat } from './common.js';

export type ClaimPolicy = 'overlap' | 'exclusive' | 'dependency';

export function claimMedium(policy: ClaimPolicy): ManagedDefinition {
  return {
    manifest: { claim: { topic: 'state', effect: 'write' }, ready: { topic: 'state', effect: 'write' } },
    run(tx, { subject, op }) {
      if (op === 'ready') { tx.put('ready', true); return true; }
      const holders = (tx.get('holders') ?? []) as string[];
      if (holders.includes(subject) || (policy !== 'overlap' && holders.length) ||
        (policy === 'dependency' && !tx.get('ready'))) return invalid('CONFLICT');
      tx.put('holders', [...holders, subject]);
      return subject;
    },
  };
}

/** The Program and each member's requests are identical across all three policy definitions. */
export async function runClaimPolicies(directory?: string) {
  const results = [];
  for (const policy of ['overlap', 'exclusive', 'dependency'] as const) {
    const members: Agent[] = [];
    let first = 0;
    let afterReady = 0;
    const executor = scriptExecutor(async port => {
      const medium = await bound(port, 'claims');
      const second = port.cause.kind !== 'change' && port.cause.value === 'after-ready';
      if (second) await port.invoke(medium, 'ready', {}, request('ready'));
      try {
        const key = second ? 'claim-after-ready' : 'claim';
        const receipt = await port.invoke(medium, 'claim', { task: 'normalize' }, request(key));
        const replay = await port.invoke(medium, 'claim', { task: 'normalize' }, request(key));
        requireThat(receipt.operationId === replay.operationId, 'A replay changed the claim');
        if (second) afterReady++; else first++;
      } catch (error) {
        if ((error as { code?: string }).code !== 'CONFLICT') throw error;
      }
    });
    const host = createHost({ directory: directory && join(directory, policy), managed: { claims: claimMedium(policy) },
      profiles: { peer: { provider: localProvider(), executor } } });
    const program = defineSwarm<null>({
      name: 'claim-policies',
      async setup(s) {
        const medium = await s.mount('claims', { adapter: 'claims', ownership: 'owned', config: {} }, request('claims'));
        for (let i = 0; i < 4; i++) {
          const a = await s.spawn({ name: 'peer-' + i, profile: 'peer' }, request('peer-' + i));
          members.push(a);
          await s.bind(a, medium, [{ topic: 'state', ops: ['claim', 'ready'] }], initial('rights-' + i));
          await s.activate(a, 'claim', request('start-' + i));
        }
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        let settled = 0;
        for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (fact.kind === 'activation.failed') throw Error('Claim fixture failed');
          if (fact.kind !== 'activation.settled') continue;
          if (++settled === 4) {
            // The same lifecycle transition runs under every policy.
            for (const a of members) await c.activate(a, 'after-ready', request('retry-' + a.id));
          }
          if (settled === 8) return c.finish({ first, afterReady }, request('done'));
        }
      },
    });
    const handle = await host.start(program, null, limits(4, 8), request('claims-run'));
    results.push({ ...await inspect(handle), policy, first, afterReady });
  }
  return results;
}
