import { randomUUID } from 'node:crypto';
import { definePolicy, type Agent, type Controller } from '@anyswarm/core/build';
import type { TurnEnd } from '../turns.js';
import { asJson, type TeamWorkspace, type ModelDelivery } from './workspace.js';

/** FULL is a definite queue refusal. A second try uses a fresh request
 * identity because an exact retry of the rejected command replays its result. */
export async function deliver(
  c: Controller,
  workspace: TeamWorkspace,
  name: string,
  agent: Agent,
  input: object,
) {
  for (let attempt = 0; ; attempt++) {
    const requestId = 'mail-' + randomUUID();
    const messages = workspace.reserve(name, requestId);
    let activation;
    try {
      activation = await c.activate(agent, asJson({ ...input, messages }), { requestId });
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code && ['FULL', 'DENIED', 'CLOSING', 'INVALID'].includes(code)) {
        if (messages.length) workspace.refused(name, requestId);
        if (code === 'FULL' && attempt === 0) continue;
      }
      throw error;
    }
    if (messages.length) workspace.admitted(name, requestId, activation);
    return activation;
  }
}

/** Consumption means the exact recipient turn completed. Independent client
 * receipts must still establish which bytes were emitted or acted on. */
export function confirmDelivery(
  workspace: TeamWorkspace,
  end: TurnEnd,
  observe?: (value: ModelDelivery) => void,
) {
  const { name, turn, state, rejected } = end;
  if (!workspace.pending.has(name)) return;
  if (rejected) workspace.resolveDelivery(name, turn, 'rejected');
  if (state !== 'settled') throw Error(rejected ? 'Recipient refused turn' : 'Unknown mailbox delivery');
  const messages = workspace.resolveDelivery(name, turn, 'settled');
  const value: ModelDelivery = { actor: name, boundary: 'idle', messages };
  workspace.deliveries.push(value);
  observe?.(structuredClone(value));
}

/** Domain routing only. Host owns admission, serial callbacks and exact-turn receipts. */
export function teamsPolicy(options: {
  workspace: TeamWorkspace;
  team: import('@anyswarm/core/build').MediumDescriptor;
  lead: string;
  members: readonly string[];
  initial?: Record<string, import('@anyswarm/core/build').Json>;
  autoDelivery?: boolean;
  onMember?: (name: string, agent: import('@anyswarm/core/build').Agent) => void;
  onStopped?: (name: string) => void;
  onDelivery?: (delivery: ModelDelivery) => void;
  live?: {
    tasks: readonly string[];
    initial: import('@anyswarm/core/build').Json;
    inspect: string;
    work: string;
  };
}) {
  const { workspace: w, team, lead, members, live } = options;
  const agents = new Map<string, import('@anyswarm/core/build').Member>();
  const ready = Promise.withResolvers<void>();
  let controls: import('@anyswarm/core/build').Swarm;
  const approvedTurns = new Set<string>();
  let observed = 0;
  const stopMember = async (name: string) => {
    await ready.promise;
    const agent = agents.get(name),
      turn = w.shutdownSettlements.get(name);
    if (!agent || name === lead || !w.approvedShutdown.has(name) || !turn || !approvedTurns.has(turn))
      throw Error('Member has not approved shutdown in a completed turn');
    await controls.stop(agent);
    w.retire(name);
    options.onStopped?.(name);
  };
  const program = definePolicy({
    name: live ? 'executable-report-tool-team' : 'task-enabled-agent-teams',
    changes: [team],
    failures: live ? 'fail' : 'handle',
    async setup(s) {
      for (const name of [lead, ...members]) {
        const profile = name === lead ? 'lead' : 'member';
        const agent = await s.spawn({ name, profile, use: [team.forRole(profile)] });
        agents.set(name, agent);
        w.register(agent);
        options.onMember?.(name, agent);
      }
      if (live) await s.input(agents.get(lead)!, live.initial);
      else
        for (const [name, agent] of agents)
          await s.input(
            agent,
            options.initial?.[name] ?? { actor: name, goal: 'Build and verify the requested report tool.' },
          );
    },
    async onEvent(s, event) {
      controls = s;
      ready.resolve();
      if ('agent' in event) {
        const name = event.agent.name;
        if (event.kind === 'settled' || event.kind === 'failed') {
          w.confirmCheckpoint(name, event.turn, event.kind);
          while (observed < w.deliveries.length) {
            const delivery = w.deliveries[observed++];
            options.onDelivery?.(structuredClone(delivery));
          }
          if (
            live &&
            name === lead &&
            w.delivered &&
            w.deliveryTurn === event.turn.id &&
            event.kind === 'settled'
          )
            return s.finish(w.delivered);
          if (
            !live &&
            name !== lead &&
            w.approvedShutdown.has(name) &&
            w.shutdownSettlements.get(name) === event.turn.id
          ) {
            approvedTurns.add(event.turn.id);
            await stopMember(name);
          }
        }
        if (
          ['unknown', 'cancelled', 'refused'].includes(event.kind) ||
          (event.kind === 'failed' && (live || name === lead || w.pending.has(name)))
        )
          throw Error('Team delivery unconfirmed');
      }
      if (live && w.delivered) return;
      if (options.autoDelivery === false || !['open', 'changed', 'settled', 'failed'].includes(event.kind))
        return;
      for (const [name, agent] of agents) {
        if (!w.live.has(name) || !s.idle(agent) || w.pending.has(name)) continue;
        const tasks = w.observe();
        const taskReady =
          live &&
          (name === lead
            ? w.tasks.some((t) => t.id === live.tasks[2] && t.status === 'completed')
            : tasks.some((t) => !t.blocked && t.status === 'pending' && (!t.owner || t.owner === name)));
        if (!taskReady && !w.hasUnread(name)) continue;
        for (let attempt = 0; attempt < 2; attempt++) {
          const { messages, through, receipt } = w.peek(name);
          const value = live
            ? { actor: name, tasks, messages, instruction: name === lead ? live.inspect : live.work }
            : { actor: name, boundary: 'idle', messages };
          try {
            await s.input(agent, asJson(value), {
              ifIdle: true,
              delivery: receipt,
              key: JSON.stringify([through, live ? tasks : null]),
            });
            break;
          } catch (error) {
            if ((error as { code?: string }).code !== 'FULL' || attempt) throw error;
          }
        }
      }
    },
  });
  return { program, agents, stopMember };
}
