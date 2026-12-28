import { defineSwarm, type Agent, type Medium, type ObservationCursor, type Json } from '@anyswarm/core/build';
import type { ManagedDefinition } from '@anyswarm/core/adapters';
import { initial, request } from '../../common.js';
import { operation, type Trial } from '../../live/trial.js';
import { TeamWorkspace, asJson, type TeamOptions, type ModelDelivery } from './workspace.js';

export const teamOperations = [
  'create',
  'assign',
  'claim',
  'complete',
  'list',
  'send',
  'checkpoint',
  'shutdown_request',
  'shutdown_response',
] as const;
export type TeamTrialOptions = TeamOptions & {
  initial?: Record<string, Json>;
  autoDelivery?: boolean;
  onStopped?: (name: string) => void;
  onMember?: (name: string, agent: Agent) => void;
  onDelivery?: (delivery: ModelDelivery) => void;
};
/** Public Task-enabled Teams behavior. Automatic routing happens at actual
 * activation/tool boundaries; the recipient never needs an inbox operation. */
export function teamsTrial(
  options: TeamTrialOptions,
): Trial & { workspace: TeamWorkspace; agents: Map<string, Agent>; stopMember: (name: string) => Promise<void> } {
  const workspace = new TeamWorkspace(options),
    agents = new Map<string, Agent>(),
    names = new Map<string, string>();
  let team: Medium, after: ObservationCursor;
  const controlReady = Promise.withResolvers<void>();
  let stopMember: (name: string) => Promise<void>;
  const managed: ManagedDefinition = {
    manifest: Object.fromEntries(
      teamOperations.map((op) => [
        op,
        { topic: 'state', effect: op === 'list' ? ('read' as const) : ('write' as const) },
      ]),
    ),
    run(tx, action) {
      const actor = names.get(action.subject);
      if (!actor) throw Error('Unknown team principal');
      const value = workspace.call(actor, action.op, action.input);
      if (action.op !== 'list')
        tx.put('team', asJson({ tasks: workspace.tasks, mailboxes: Object.fromEntries(workspace.mailboxes) }));
      if (action.op === 'send' && value.status === 'sent') tx.append('state', asJson({ target: value.target }));
      return asJson(value);
    },
  };
  const delivery = (actor: string, boundary: 'idle' | 'tool') => {
    const value: ModelDelivery = { actor, boundary, messages: workspace.drain(actor) };
    workspace.deliveries.push(value);
    options.onDelivery?.(structuredClone(value));
    return value;
  };
  const program = defineSwarm<null>({
    name: 'task-enabled-agent-teams',
    async setup(s) {
      team = await s.mount('team', { adapter: 'team', ownership: 'owned', config: {} }, request('team'));
      for (const name of [options.lead, ...options.members]) {
        const agent = await s.spawn(
          { name, profile: name === options.lead ? 'lead' : 'member' },
          request('member-' + name),
        );
        names.set(agent.id, name);
        agents.set(name, agent);
        options.onMember?.(name, agent);
        const ops =
          name === options.lead
            ? teamOperations.filter((op) => !['claim', 'complete', 'shutdown_response'].includes(op))
            : teamOperations.filter((op) => !['create', 'assign', 'shutdown_request'].includes(op));
        await s.bind(agent, team, [{ topic: 'state', ops }], initial('team-' + name));
      }
      after = (await s.snapshot()).cursor;
      for (const [name, agent] of agents)
        await s.activate(
          agent,
          options.initial?.[name] ?? { actor: name, goal: 'Build and verify the requested report tool.' },
          request('start-' + name),
        );
    },
    async controller(c) {
      stopMember = async (name) => {
        const agent = agents.get(name);
        if (
          !agent ||
          name === options.lead ||
          !workspace.approvedShutdown.has(name) ||
          !workspace.shutdownSettlements.has(name)
        )
          throw Error('Member has not approved shutdown');
        const result = await c.stop(agent, request('consensual-stop-' + name));
        if (result.status !== 'confirmed' || result.execution !== 'stopped' || result.remaining.length)
          throw Error('Member stop unconfirmed');
        workspace.retire(name);
        options.onStopped?.(name);
      };
      controlReady.resolve();
      const busy = new Set<string>(),
        queued = new Set<string>();
      let serial = 0;
      for await (const fact of c.watch(c.run, { after, signal: c.signal })) {
        const actor = fact.actorId ? names.get(fact.actorId) : undefined;
        if (fact.kind === 'activation.dispatched' && actor) {
          busy.add(actor);
          queued.delete(actor);
        }
        if ((fact.kind === 'activation.settled' || fact.kind === 'activation.failed') && actor) {
          busy.delete(actor);
          if (
            workspace.approvedShutdown.has(actor) &&
            fact.subject?.id === workspace.shutdownSettlements.get(actor)
          )
            await stopMember(actor);
        }
        if (options.autoDelivery !== false)
          for (const [name, agent] of agents) {
            if (!workspace.live.has(name) || busy.has(name) || queued.has(name) || !workspace.hasUnread(name))
              continue;
            const value = delivery(name, 'idle');
            queued.add(name);
            await c.activate(agent, asJson(value), request('delivery-' + serial++));
          }
      }
    },
  });
  const memberTools = [
    operation('team', 'list', 'Inspect named tasks, dependencies, owners and results.'),
    operation('team', 'claim', 'Atomically claim a ready task.', { task: { type: 'string' } }),
    operation('team', 'complete', 'Complete your owned task with reusable output.', {
      task: { type: 'string' },
      result: {},
    }),
    operation('team', 'send', 'Durably deliver a private message directly to any named live teammate or Lead.', {
      target: { type: 'string' },
      body: { type: 'string' },
    }),
    operation('team', 'checkpoint', 'Continue work at a tool boundary; addressed messages arrive automatically.', {
      toolResult: { type: 'object' },
    }),
    operation('team', 'shutdown_response', 'Approve or explain refusal of a shutdown request.', {
      approve: { type: 'boolean' },
      reason: { type: 'string' },
    }),
  ];
  return {
    program,
    workspace,
    agents,
    stopMember: async (name) => {
      await controlReady.promise;
      await stopMember(name);
    },
    managed: { team: managed },
    roles: {
      lead: {
        workspace: 'tools-only',
        instructions:
          'You are Lead. Create named tasks with explicit dependencies, assign tasks when useful, and let teammates claim unassigned ready work. Receive direct messages and idle/error notices automatically. Read completed results, verify the final executable artifact and deliver the result. A task assigned while blocked retains its owner. Never invent teammate output.',
        tools: [
          ...memberTools.filter(
            (tool) => !['team_claim', 'team_complete', 'team_shutdown_response'].includes(tool.name),
          ),
          operation('team', 'create', 'Create one named task with existing dependencies.', {
            task: { type: 'object' },
          }),
          operation('team', 'assign', 'Preassign a task without bypassing its dependencies.', {
            task: { type: 'string' },
            actor: { type: 'string' },
          }),
          operation('team', 'shutdown_request', 'Ask a teammate for consensual shutdown.', {
            target: { type: 'string' },
            reason: { type: 'string' },
          }),
        ],
      },
      member: {
        workspace: 'writable',
        optionalFiles: ['report.mjs'],
        instructions:
          'You are an independent named teammate. Inspect the shared task list, claim ready unowned work, or work on your assigned task once dependencies are complete. Claims are atomic; if another member owns it, choose another task. Produce and locally test executable reusable source. Send private facts and code directly to peers through team_send, including Lead when appropriate. Messages are automatically supplied at input boundaries; do not poll an inbox. A shutdown request is a negotiation: approve when safe, otherwise explain why you need to continue. End your turn when waiting; unchanged state does not restart you.',
        tools: memberTools,
      },
    },
    limits: {
      maxMembers: options.members.length + 1,
      maxConcurrent: Math.min(4, options.members.length + 1),
      maxQueue: 16,
      maxActivations: 32,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
    },
  };
}
