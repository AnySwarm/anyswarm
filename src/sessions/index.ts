import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { failure, same } from '../contracts/commands.js';
import type { Activation, Agent } from '../contracts/sdk.js';
import type { Executor } from '../contracts/ports.js';
import type { Profile } from '../run/options.js';
import { declarations, selectTools } from './tools.js';
import { runSession, validateSettings, type MemberSession, type SessionOptions } from './turn.js';

export type * from '../contracts/session.js';
export * from '../environments/index.js';
export type { SessionTool } from './tools.js';
export type { SessionEvent, SessionOptions } from './turn.js';

type State = Awaited<ReturnType<Executor['status']>>;
type Turn = { state: State; cancel: AbortController; done: Promise<void> };
type Session = MemberSession & { turn?: Turn; closing: boolean; history: Set<string> };
const key = (x: Activation | Agent) => JSON.stringify([x.run, x.id, x.generation]);

async function confirmed(pending: Promise<boolean>, stopMs: number): Promise<'stopped' | 'unknown'> {
  let timer;
  try {
    const timeout = new Promise<false>(resolve => { timer = setTimeout(resolve, stopMs, false); });
    return await Promise.race([pending, timeout]) ? 'stopped' : 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

/** One persistent native thread per Agent and one short-lived transport per activation. */
export function sessionProfile(config: SessionOptions): Profile {
  const { environment, stopMs = 10_000 } = config;
  if (!Number.isSafeInteger(stopMs) || stopMs < 1 || stopMs > 120_000) throw failure('INVALID');
  const external = config.command !== undefined;
  if (typeof config.settings !== 'function') validateSettings(config.settings, external, environment.trustedLocal);
  const command = config.command ?? {
    command: process.execPath, args: [fileURLToPath(new URL('../native-sessions/worker.js', import.meta.url))],
  };
  const options = {
    ...config,
    command,
    external,
    tools: config.tools === undefined ? undefined : declarations(config.tools),
  };
  const sessions = new Map<string, Session>();
  const turns = new Map<string, Turn>();

  const executor: Executor = {
    nonRecoverable: true,
    inputReceipt: 'session',
    validateTools(requested) {
      selectTools(options.tools, requested);
    },
    async open(agent, lease) {
      if (sessions.has(key(agent))) throw failure('CONFLICT');
      sessions.set(key(agent), { lease, children: new Map(), closing: false, history: new Set() });
      return { instance: randomUUID(), capabilities: ['boundedStop'] };
    },
    async dispatch(activation, agent, cause, port, signal, settled, received) {
      const session = sessions.get(key(agent));
      const identity = key(activation);
      if (
        !session ||
        session.turn ||
        session.closing ||
        signal.aborted ||
        turns.has(identity) ||
        !same(activation, port.activation) ||
        !same(agent, port.self)
      )
        return 'rejected';
      const cancel = new AbortController();
      const running = AbortSignal.any([signal, cancel.signal]);
      const turn: Turn = { state: 'busy', cancel, done: Promise.resolve() };
      turns.set(identity, turn);
      session.history.add(identity);
      session.turn = turn;
      turn.done = runSession(options, session, cause, port, running, received)
        .catch(() => 'failed' as const)
        .then(state => {
          turn.state = state;
          if (state === 'unknown') return;
          session.turn = undefined;
          settled?.(state);
        });
      return 'accepted';
    },
    async status(activation) {
      return turns.get(key(activation))?.state ?? 'unknown';
    },
    async interrupt(activation) {
      const turn = turns.get(key(activation));
      if (!turn) return 'unknown';
      turn.cancel.abort();
      return confirmed(
        turn.done.then(() => turn.state !== 'unknown'),
        stopMs,
      );
    },
    async stop(agent) {
      const ref = key(agent);
      const session = sessions.get(ref);
      if (!session) return 'unknown';
      session.closing = true;
      session.turn?.cancel.abort();
      const stopped = await confirmed(
        environment.stop(session.lease).then(s => s === 'stopped'),
        stopMs,
      );
      if (stopped === 'stopped') {
        for (const turn of session.history) turns.delete(turn);
        sessions.delete(ref);
      }
      return stopped;
    },
  };
  return { provider: environment.provider, executor, workspaces: config.workspaces };
}

export {localCodexProfile,type LocalCodexOptions,type LocalProfile} from './local-codex.js';
