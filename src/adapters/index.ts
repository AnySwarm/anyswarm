export { managedState } from '../contracts/managed-state.js';
import { randomUUID } from 'node:crypto';
import { commandCode } from '../contracts/commands.js';
import type { AgentPort, Json } from '../contracts/sdk.js';
import type { Provider, Executor, Lease } from '../contracts/ports.js';

export type * from '../contracts/ports.js';

/** In-process fixtures run trusted code only. They provide no filesystem or network isolation. */
export function localProvider(): Provider {
  const leases = new Map<string, Lease>();
  return {
    processLocal: true,
    capabilities: [],
    async allocate(a) {
      const lease = { provider: 'local', deployment: a.run, resourceKey: a.id, generation: a.generation };
      leases.set(a.id, lease);
      return { ...lease };
    },
    async find(a) {
      return leases.has(a.id) ? [{ ...leases.get(a.id)! }] : [];
    },
    async release(l) {
      const lease = leases.get(l.resourceKey);
      if (lease && (lease.generation !== l.generation || lease.deployment !== l.deployment)) return 'unknown';
      leases.delete(l.resourceKey);
      return 'released';
    },
  };
}

export type Script = (port: AgentPort, signal: AbortSignal) => unknown;

export function scriptExecutor(script: Script): Executor {
  type Activity = { agent: string; state: 'busy' | 'settled' | 'failed'; abort: AbortController };
  const turns = new Map<string, Activity>();
  function stop(turn?: Activity) {
    turn?.abort.abort();
    return turn?.state === 'busy' ? ('unknown' as const) : ('stopped' as const);
  }
  return {
    processLocal: true,
    async open() {
      return { instance: randomUUID(), capabilities: [] };
    },
    async dispatch(x, a, _cause, port, signal, onSettled) {
      if (turns.has(x.id) || signal.aborted) return 'rejected';
      const turn: Activity = { agent: a.id, state: 'busy', abort: new AbortController() };
      turns.set(x.id, turn);
      const running = AbortSignal.any([signal, turn.abort.signal]);
      function finish(status: 'settled' | 'failed') {
        turn.state = status;
        onSettled?.(status);
      }
      void Promise.resolve()
        .then(() => {
          running.throwIfAborted();
          return script(port, running);
        })
        .then(
          () => finish('settled'),
          () => finish('failed'),
        );
      return 'accepted';
    },
    async status(x) {
      return turns.get(x.id)?.state ?? 'unknown';
    },
    async interrupt(x) {
      return stop(turns.get(x.id));
    },
    async stop(a) {
      let pending = false;
      for (const [id, t] of turns)
        if (t.agent === a.id) {
          if (stop(t) === 'unknown') pending = true;
          else turns.delete(id);
        }
      return pending ? 'unknown' : 'stopped';
    },
  };
}

const commands = [
  'bindings',
  'readTopic',
  'invoke',
  'lookup',
  'changes',
  'ack',
  'wakeOnSelf',
  'spawn',
  'bind',
  'startChild',
] as const;

/** One authenticated port per activation. An untrusted tool can only supply method and arguments. */
export async function dispatchTool(port: AgentPort, json: string): Promise<Json> {
  try {
    if (Buffer.byteLength(json) > 1024 * 1024) throw Error();
    const msg = JSON.parse(json);
    if (!msg || Object.keys(msg).length !== 2 || !commands.includes(msg.method) || !Array.isArray(msg.args))
      throw Error();
    const method: (typeof commands)[number] = msg.method;
    const value = await Reflect.apply(port[method], port, msg.args);
    return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) };
  } catch (error) {
    const { operationId } = (error ?? {}) as { operationId?: string };
    return { ok: false, code: commandCode(error, 'INVALID'), ...(operationId ? { operationId } : {}) };
  }
}
