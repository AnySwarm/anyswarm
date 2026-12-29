import { definePolicy } from '@anyswarm/core/build';
import { asJson, type TeamWorkspace, type ModelDelivery } from './workspace.js';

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
  const { workspace, team, lead, members, live } = options;
  const agents = new Map<string, import('@anyswarm/core/build').Member>();
  const ready = Promise.withResolvers<void>();
  let controls: import('@anyswarm/core/build').Swarm;
  const approvedTurns = new Set<string>();
  const offered = new Map<string, string>();
  let observed = 0;
  const stopMember = async (name: string) => {
    await ready.promise;
    const agent = agents.get(name),
      turn = workspace.shutdownSettlements.get(name);
    if (!agent || name === lead || !workspace.approvedShutdown.has(name) || !turn || !approvedTurns.has(turn))
      throw Error('Member has not approved shutdown in a completed turn');
    await controls.stop(agent);
    workspace.retire(name);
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
        workspace.register(agent);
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
          workspace.confirmCheckpoint(name, event.turn, event.kind);
          while (observed < workspace.deliveries.length) {
            const delivery = workspace.deliveries[observed++];
            options.onDelivery?.(structuredClone(delivery));
          }
          if (
            live &&
            name === lead &&
            workspace.delivered &&
            workspace.deliveryTurn === event.turn.id &&
            event.kind === 'settled'
          )
            return s.finish(workspace.delivered);
          if (
            !live &&
            name !== lead &&
            workspace.approvedShutdown.has(name) &&
            workspace.shutdownSettlements.get(name) === event.turn.id
          ) {
            approvedTurns.add(event.turn.id);
            await stopMember(name);
          }
        }
        if (
          ['unknown', 'cancelled', 'refused'].includes(event.kind) ||
          (event.kind === 'failed' && (live || name === lead || workspace.pending.has(name)))
        )
          throw Error('Team delivery unconfirmed');
      }
      if (live && workspace.delivered) return;
      if (options.autoDelivery === false || !['open', 'changed', 'settled', 'failed'].includes(event.kind))
        return;
      for (const [name, agent] of agents) {
        if (!workspace.live.has(name) || !s.idle(agent) || workspace.pending.has(name)) continue;
        const tasks = workspace.observe();
        const taskReady =
          live &&
          (name === lead
            ? workspace.tasks.some((t) => t.id === live.tasks[2] && t.status === 'completed')
            : tasks.some((t) => !t.blocked && t.status === 'pending' && (!t.owner || t.owner === name)));
        if (!taskReady && !workspace.hasUnread(name)) continue;
        for (let attempt = 0; attempt < 2; attempt++) {
          const { messages, through, receipt } = workspace.peek(name);
          const key = JSON.stringify([agent.run, agent.id, agent.generation, through, live ? tasks : null]);
          // Consuming mail changes its preview, not the already offered task version.
          if (offered.get(agent.id) === key) break;
          const value = live
            ? { actor: name, tasks, messages, instruction: name === lead ? live.inspect : live.work }
            : { actor: name, boundary: 'idle', messages };
          try {
            const turn = await s.input(agent, asJson(value), {
              ifIdle: true,
              delivery: receipt && s.delivery(receipt),
              key,
            });
            if (turn) offered.set(agent.id, key);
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
