import { defineMedium, type Agent, type Json } from '@anyswarm/core/build';
import type { AttachedMedium } from '@anyswarm/core/adapters';
import { teamsPolicy } from './delivery.js';
import { operation, type Trial } from '../../live/trial.js';
import { TeamWorkspace, teamEndpoint, type TeamOptions, type ModelDelivery } from './workspace.js';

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
): Trial & {
  attached: Record<string, () => AttachedMedium>;
  workspace: TeamWorkspace;
  agents: Map<string, Agent>;
  stopMember: (name: string) => Promise<void>;
} {
  const workspace = new TeamWorkspace(options),
    names = new Map<string, string>();
  const memberTools = [
    operation('team', 'list', 'Inspect named tasks, dependencies, owners and results.'),
    operation('team', 'claim', 'Atomically claim a ready task.', { task: { type: 'string' } }),
    operation('team', 'complete', 'Complete your owned task with reusable output.', {
      task: { type: 'string' },
      result: {},
    }),
    operation(
      'team',
      'send',
      'Durably deliver a private message directly to any named live teammate or Lead.',
      { target: { type: 'string' }, body: { type: 'string' } },
    ),
    operation(
      'team',
      'checkpoint',
      'Continue work at a tool boundary; addressed messages arrive automatically.',
      { toolResult: { type: 'object' } },
    ),
    operation('team', 'shutdown_response', 'Approve or explain refusal of a shutdown request.', {
      approve: { type: 'boolean' },
      reason: { type: 'string' },
    }),
  ];
  const leadTools = [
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
  ];
  const team = defineMedium({
    name: 'team',
    attached: 'team',
    watch: workspace.watch,
    tools: [...new Map([...memberTools, ...leadTools].map((t) => [t.name, t])).values()],
    roles: {
      lead: leadTools.map((t) => ('op' in t.target ? t.target.op : '')),
      member: memberTools.map((t) => ('op' in t.target ? t.target.op : '')),
    },
  });
  const {
    program,
    agents: members,
    stopMember,
  } = teamsPolicy({
    ...options,
    workspace,
    team,
    onMember: (name, agent) => {
      names.set(agent.id, name);
      options.onMember?.(name, agent);
    },
  });
  return {
    program,
    workspace,
    agents: members,
    stopMember,
    managed: {},
    attached: { team: () => teamEndpoint(workspace, (subject) => names.get(subject), teamOperations) },
    roles: {
      lead: {
        workspace: 'tools-only',
        instructions:
          'You are Lead. Create named tasks with explicit dependencies, assign tasks when useful, and let teammates claim unassigned ready work. Receive direct messages and idle/error notices automatically. Read completed results, verify the final executable artifact and deliver the result. A task assigned while blocked retains its owner. Never invent teammate output.',
        tools: [...team.forRole('lead').tools],
      },
      member: {
        workspace: 'writable',
        optionalFiles: ['report.mjs'],
        instructions:
          'You are an independent named teammate. Inspect the shared task list, claim ready unowned work, or work on your assigned task once dependencies are complete. Claims are atomic; if another member owns it, choose another task. Produce and locally test executable reusable source. Send private facts and code directly to peers through team_send, including Lead when appropriate. Messages are automatically supplied at input boundaries; do not poll an inbox. A shutdown request is a negotiation: approve when safe, otherwise explain why you need to continue. End your turn when waiting; unchanged state does not restart you.',
        tools: [...team.forRole('member').tools],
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
