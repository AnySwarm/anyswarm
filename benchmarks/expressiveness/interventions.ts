import type { Agent, AgentPort } from '@anyswarm/core/build';
import type { GitProof } from './git/proof.js';
import type { teamRepository } from './git/server.js';
import { sha256 } from './route.js';

type Repository = Awaited<ReturnType<typeof teamRepository>>;
type Deferred = {
  proof: { at: number; activation: string; requestId: string; digest: string };
  send: () => ReturnType<AgentPort['invoke']>;
};

/** Hold the actual member's intent outside the Host. A lost response is visible to the client.
 * Later delivery still goes through the original activation's port, with the original request ID. */
export function delayedClaim() {
  const pending = new Map<string, Deferred>();
  return {
    intercept(port: AgentPort): AgentPort {
      return {
        ...port,
        async invoke(medium, op, input, request) {
          if (op !== 'claim' || !input || typeof input !== 'object' || !('task' in input) || input.task !== 'late-write')
            return port.invoke(medium, op, input, request);
          const actor = port.self.id;
          if (pending.has(actor)) throw Object.assign(Error('Duplicate delayed intent'), { code: 'CONFLICT' });
          const args = structuredClone([medium, op, input, request] as const);
          const activation = port.activation.id;
          const requestId = request.requestId;
          const digest = sha256(JSON.stringify([actor, activation, requestId, op, input]));
          pending.set(actor, { proof: { at: Date.now(), activation, requestId, digest }, send: () => port.invoke(...args) });
          throw Object.assign(Error('Deferred delivery'), { code: 'UNKNOWN' });
        },
      };
    },
    async release(actor: string) {
      const held = pending.get(actor);
      if (!held) throw Error('No pre-retirement claim to deliver');
      pending.delete(actor);
      try { await held.send(); }
      catch (error) {
        if ((error as { code?: string }).code === 'DENIED') return { queued: held.proof, port: 'DENIED' };
        throw error;
      }
      throw Error('Retired authority accepted a delayed claim');
    },
  };
}

export function delayedWrites() {
  const passwords = new Map<string, string>();
  const claim = delayedClaim();
  return {
    intercept: claim.intercept, passwords,
    async send(repository: Repository, actor: Agent, successor?: Agent): Promise<GitProof['late']> {
      const at = Date.now();
      const before = await repository.head();
      const held = repository.held(actor.id);
      if (!held || !held.packet.length || sha256(held.packet) !== held.digest || held.preparedAt > at)
        throw Error('No valid packet from the earlier live writer');
      const old = successor ? await claim.release(actor.id) : undefined;
      const password = passwords.get(actor.id);
      if (!password) throw Error('No expired Git credential');
      const auth = Buffer.from(actor.id + ':' + password).toString('base64');
      const response = await fetch(repository.url + '/git-receive-pack', {
        method: 'POST', body: new Uint8Array(held.packet), redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'authorization': 'Basic ' + auth, 'content-type': 'application/x-git-receive-pack-request' },
      });
      await response.body?.cancel();
      const after = await repository.head();
      if (response.status !== 401 || after !== before) throw Error('Stale Git authority or ambiguous external effect');
      return { actor: actor.id, successor: successor?.id, at, http: response.status,
        ...old, packetDigest: held.digest, before, after };
    },
  };
}
