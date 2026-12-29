// Executable spike against the public #415 Host. Per-run state, attached media,
// one in-flight input per member, no direct operator input on this path.
import {
  activationStatus,
  defineSwarm,
  type Activation,
  type Agent,
  type Controls,
  type Controller,
  type Json,
  type Medium,
  type Grant,
  type Program,
  type ActivationStatus,
} from '@anyswarm/core/build';

export type Access = { name: string; adapter: string; grants: readonly Grant[] };
export type Receipt = {
  member: string;
  resolve(state: 'confirm' | 'release' | 'uncertain'): void;
};
export type Event =
  | { kind: 'open' | 'tick'; at: number }
  | {
      kind: 'accepted' | 'refused' | 'settled' | 'failed' | 'cancelled' | 'unknown';
      at: number;
      agent: Agent;
      turn: Activation;
    };
export interface Swarm {
  spawn(spec: { name: string; profile: string; use: readonly Access[]; prompt?: Json }): Promise<Agent>;
  input(agent: Agent, value: Json, options?: { delivery?: Receipt }): Promise<Activation>;
  idle(agent: Agent): boolean;
  stop(agent: Agent): Promise<void>;
  finish(value: Json): Promise<void>;
}
export interface Policy {
  name: string;
  setup(s: Swarm): Promise<void>;
  onEvent?(s: Swarm, e: Event): Promise<void>;
  tickMs?: number;
  failures?: 'handle';
}
type Pending = { agent: Agent; turn: Activation; delivery?: Receipt; accepted: boolean };
const key = (x: Agent | Activation) => JSON.stringify([x.run, x.id, x.generation]);

// Only a prototype of the event source. The production SDK must feed policy from
// authoritative state transitions, independent of diagnostic log retention.
export function compile(policy: Policy, now: () => number = Date.now): Program<null> {
  const mounts = new Map<string, { descriptor: Access; medium: Medium }>();
  const active = new Map<string, Pending>();
  const busy = new Set<string>();
  let sequence = 0,
    closed = false;
  const request = () => ({ requestId: 'sdk-' + ++sequence });

  function port(c: Controls): Swarm {
    return {
      async spawn({ name, profile, use, prompt }) {
        for (const descriptor of use) {
          const found = mounts.get(descriptor.name);
          if (found && found.descriptor !== descriptor) throw Error('Conflicting medium');
          if (found) continue;
          if (!('mount' in c) || typeof c.mount !== 'function') throw Error('Undeclared medium');
          const medium = await c.mount(
            descriptor.name,
            {
              adapter: descriptor.adapter,
              ownership: 'attached',
              config: {},
            },
            request(),
          );
          mounts.set(descriptor.name, { descriptor, medium });
        }
        const member = await c.spawn({ name, profile }, request());
        for (const d of use)
          await c.bind(member, mounts.get(d.name)!.medium, d.grants, { ...request(), ifVersion: 0 });
        if (prompt !== undefined) await this.input(member, prompt);
        return member;
      },
      idle: (a) => !busy.has(key(a)),
      async input(agent, value, { delivery } = {}) {
        if (!this.idle(agent) || (delivery && delivery.member !== key(agent)))
          throw Error('Invalid recipient');
        busy.add(key(agent));
        try {
          const turn = await c.activate(agent, value, request());
          active.set(key(turn), { agent, turn, delivery, accepted: false });
          return turn;
        } catch (error) {
          busy.delete(key(agent));
          delivery?.resolve((error as { code?: string }).code === 'FULL' ? 'release' : 'uncertain');
          throw error;
        }
      },
      async stop(member) {
        const result = await c.stop(member, request());
        if (result.status !== 'confirmed' || result.execution !== 'stopped' || result.remaining.length)
          throw Error('Member still has a writer');
        for (const [id, p] of active)
          if (key(p.agent) === key(member)) {
            p.delivery?.resolve('uncertain');
            active.delete(id);
          }
        busy.delete(key(member));
      },
      async finish(value) {
        if (!('finish' in c)) throw Error('finish during setup');
        closed = true;
        await (c as Controller).finish(value, request());
      },
    };
  }

  async function controller(c: Controller) {
    const swarm = port(c);
    const send = (e: Event) => policy.onEvent!(swarm, e);
    const update = async (
      p: Pending,
      state: ActivationStatus['state'],
      dispatch: ActivationStatus['dispatch'],
    ) => {
      const { agent, turn, delivery } = p;
      if (dispatch === 'accepted' && !p.accepted) {
        p.accepted = true;
        await send({ kind: 'accepted', at: now(), agent, turn });
      }
      if (closed || !active.has(key(turn))) return;
      if (state === 'queued' || state === 'dispatched' || state === 'accepted') return;
      const kind =
        dispatch === 'rejected' && state === 'failed'
          ? 'refused'
          : state === 'settled' && dispatch !== 'accepted'
            ? 'unknown'
            : state;
      delivery?.resolve(kind === 'settled' ? 'confirm' : kind === 'refused' ? 'release' : 'uncertain');
      active.delete(key(turn));
      busy.delete(key(agent));
      await send({ kind, at: now(), agent, turn });
    };
    const rescan = async () => {
      const { cursor } = await c.snapshot();
      for (const p of [...active.values()]) {
        if (closed || !active.has(key(p.turn))) continue;
        const { state, dispatch } = await activationStatus(c, p.turn);
        await update(p, state, dispatch);
      }
      return cursor;
    };
    let after = await rescan();
    await send({ kind: 'open', at: now() });
    while (!closed && !c.signal.aborted) {
      const timer = new AbortController();
      const ms = policy.tickMs ?? 1000;
      const due = performance.now() + ms;
      const handle = setTimeout(() => timer.abort(), ms);
      const signal = AbortSignal.any([timer.signal, c.signal]);
      try {
        for await (const fact of c.watch(c.run, { after, signal })) {
          after = fact.cursor;
          const ref = fact.subject;
          const p = ref?.kind === 'activation' ? active.get(key(ref)) : undefined;
          if (p && /^activation\.(accepted|failed|settled|unknown|cancelled)$/.test(fact.kind)) {
            const dispatch = (fact.data as { dispatch?: ActivationStatus['dispatch'] })?.dispatch;
            await update(p, fact.kind.slice(11) as ActivationStatus['state'], dispatch ?? 'unknown');
          }
          if (closed) return;
          if (performance.now() >= due) {
            timer.abort();
            break;
          }
        }
        if (!signal.aborted) throw Error('Unexpected observation end');
      } catch (error) {
        if ((error as { code?: string }).code !== 'GAP') throw error;
        after = await rescan();
      } finally {
        clearTimeout(handle);
        timer.abort();
      }
      if (!closed && !c.signal.aborted) await send({ kind: 'tick', at: now() });
    }
  }
  return defineSwarm<null>({
    name: policy.name,
    setup: async (s) => policy.setup(port(s)),
    controller: policy.onEvent ? controller : undefined,
  });
}

import type { SessionTool } from '@anyswarm/core/sessions';
type Projection = { name: string; op: string; properties?: Record<string, Json>; required?: string[] };
export function role(
  name: string,
  topic: string,
  label: string,
  actions: Projection[],
  unprojected: string[] = [],
) {
  const ops = [...new Set([...actions.map((a) => a.op), ...unprojected])];
  const tools: SessionTool[] = actions.map((a) => ({
    name: a.name,
    description: label + a.op + '.',
    inputSchema: {
      type: 'object',
      properties: a.properties ?? {},
      ...(a.required ? { required: a.required } : {}),
      additionalProperties: false,
    } as Json,
    target: { medium: name, topic, op: a.op },
  }));
  return { name, adapter: name, grants: [{ topic, ops }], tools };
}
