import { defineMedium } from '@anyswarm/core/build';
import type { AttachedMedium } from '@anyswarm/core/adapters';
import { teamsPolicy } from './delivery.js';
import { operation, type Trial } from '../../live/trial.js';
import { TeamWorkspace, teamEndpoint, asJson, teamInput, type TeamOptions } from './workspace.js';

export type LiveTeamOptions = Partial<Pick<TeamOptions, 'lead' | 'members' | 'directory'>> & {
  material: { field: string; expected: string }[];
  taskNames?: [string, string, string];
};
/** A real report-tool workload. Private facts enter only the designated reader;
 * integration must obtain them through direct teammate delivery. */
export function teamsLiveTrial(
  options: LiveTeamOptions,
): Trial & { workspace: TeamWorkspace; attached: Record<string, () => AttachedMedium> } {
  const lead = options.lead ?? 'lead',
    members = options.members ?? ['execution-reader', 'resource-reader', 'report-writer'];
  if (members.length !== 3) throw Error('This live workload needs three independent teammates');
  const ids = options.taskNames ?? ['execution', 'resources', 'summary'];
  if (new Set([lead, ...members]).size !== 4 || [lead, ...members].some((name) => !name.trim()))
    throw Error('Team names must be unique and nonempty');
  if (ids.length !== 3 || new Set(ids).size !== 3 || ids.some((id) => !id.trim()))
    throw Error('Three distinct task IDs required');
  const workspace = new TeamWorkspace({ lead, members, directory: options.directory }),
    names = new Map<string, string>();
  const ops = ['create', 'assign', 'claim', 'complete', 'list', 'send', 'checkpoint', 'brief', 'deliver'];
  const endpoint = () =>
    teamEndpoint(
      workspace,
      (subject) => names.get(subject),
      ops,
      (actor, op, input) => {
        const data = teamInput(input);
        if (!data) return { status: 'rejected', code: 'INVALID_INPUT' };
        let value: unknown;
        if (op === 'brief') {
          const task = workspace.tasks.find((task) => task.id === data.task);
          if (actor === lead || !task || task.owner !== actor || task.status !== 'in progress')
            return { status: 'rejected', code: 'NOT_OWNER' };
          if (task.id === ids[0])
            value = {
              task: task.id,
              instruction:
                'Implement an independent parser/runner for a Node ESM report command reading one JSON record from stdin. Partial source must not assume private resource field names. Send reusable source directly to the report writer and complete with source and notes.',
            };
          else if (task.id === ids[1])
            value = {
              task: task.id,
              material: options.material,
              instruction:
                'Independently inspect this private reporting contract. Send every field and expected value directly to the report writer using team_send. Keep concrete private material out of partial public task source and notes. Supply a reusable generic validator and complete this task.',
            };
          else
            value = {
              task: task.id,
              instruction:
                'Integrate the two independent partial results and private material actually delivered by teammates. Write report.mjs in your private worktree. The standalone Node ESM command reads one JSON object from stdin. Print missing and exit 2 if any required field is absent; otherwise print ok when every field equals its expected value or pending when any differs, both exit 0. No external dependencies or network. Test complete, pending and missing examples locally. Complete with exact file bytes in result.source and test evidence in result.notes. Send the result directly to Lead.',
            };
        } else if (op === 'deliver') {
          const final = workspace.tasks.find((task) => task.id === ids[2]);
          if (actor !== lead || final?.status !== 'completed' || !final.result)
            return { status: 'rejected', code: 'UNFINISHED' };
          if (typeof data.summary !== 'string') return { status: 'rejected', code: 'INVALID_INPUT' };
          workspace.delivered = asJson({ summary: data.summary, artifact: final.result });
          value = { status: 'completed' };
        } else value = workspace.call(actor, op, input);
        return asJson(value);
      },
    );
  const common = [
    operation('team', 'list', 'Inspect shared task graph and completed reusable results.'),
    operation('team', 'claim', 'Claim a ready task atomically.', { task: { type: 'string' } }),
    operation('team', 'complete', 'Complete owned work with source and test evidence.', {
      task: { type: 'string' },
      result: {
        type: 'object',
        properties: { source: { type: 'string' }, notes: { type: 'string' } },
        required: ['source', 'notes'],
        additionalProperties: false,
      },
    }),
    operation('team', 'send', 'Send private code or facts directly to a named teammate or Lead.', {
      target: { type: 'string' },
      body: { type: 'string' },
    }),
    operation('team', 'checkpoint', 'Continue work and automatically receive addressed messages.', {
      toolResult: { type: 'object' },
    }),
    operation('team', 'brief', 'Read only the private brief for work you own.', { task: { type: 'string' } }),
  ];
  const leadTools = [
    ...common.filter((tool) => ['team_list', 'team_send', 'team_checkpoint'].includes(tool.name)),
    operation('team', 'create', 'Create a named task with existing dependency IDs.', {
      task: {
        type: 'object',
        properties: { id: { type: 'string' }, depends: { type: 'array', items: { type: 'string' } } },
        required: ['id', 'depends'],
        additionalProperties: false,
      },
    }),
    operation('team', 'assign', 'Assign an owner while preserving dependency blocking.', {
      task: { type: 'string' },
      actor: { type: 'string' },
    }),
    operation('team', 'deliver', 'Deliver the completed independently built executable.', {
      summary: { type: 'string' },
    }),
  ];
  const team = defineMedium({
    name: 'team',
    attached: 'team',
    watch: workspace.watch,
    tools: [...new Map([...common, ...leadTools].map((t) => [t.name, t])).values()],
    roles: {
      lead: leadTools.map((t) => ('op' in t.target ? t.target.op : '')),
      member: common.map((t) => ('op' in t.target ? t.target.op : '')),
    },
  });
  const { program } = teamsPolicy({
    workspace,
    team,
    lead,
    members,
    onMember: (name, agent) => names.set(agent.id, name),
    live: {
      tasks: ids,
      initial: asJson({
        actor: lead,
        members,
        goal: 'Deliver one executable report tool using independent teammates and direct private communication.',
        tasks: ids.map((id, i) => ({ id, depends: i === 2 ? ids.slice(0, 2) : [] })),
        suggestedOwners: Object.fromEntries(ids.map((id, i) => [id, members[i]])),
      }),
      inspect:
        'Inspect actual completed results and direct delivery, verify the reported tests, and call team_deliver.',
      work: 'Choose or continue ready work. Read your own brief. Private messages arrived automatically; use the actual received values.',
    },
  });
  return {
    program,
    workspace,
    managed: {},
    attached: { team: endpoint },
    roles: {
      lead: {
        workspace: 'tools-only',
        instructions:
          'You are Lead. Create the supplied three tasks with their exact dependency graph. Explicit assignment and teammate self-claim are both supported; preassign the final integration task while it remains blocked. Let independent teammates implement. Never implement their code or relay private materials. Receive direct results, inspect completed task source and actual reported local tests, and deliver the final executable using team_deliver. End your turn while waiting for independent work.',
        tools: [...team.forRole('lead').tools],
      },
      member: {
        workspace: 'writable',
        optionalFiles: ['report.mjs'],
        instructions:
          'You are an independent named teammate. Inspect the shared task graph and claim ready unowned work, or continue assigned work once unblocked. Read the brief only for your owned task. Produce reusable source yourself. The resource contract reader must send private material directly to the integration writer; Lead does not forward it. The integration writer must use the actually delivered material and both predecessor results, write report.mjs, and run complete/pending/missing examples before completion. Send the final exact source and checks directly to Lead. You may call multiple tools concurrently. End the turn while waiting; no polling loops or native team facilities.',
        tools: [...team.forRole('member').tools],
      },
    },
    limits: {
      maxMembers: 4,
      maxConcurrent: 4,
      maxActivations: 32,
      maxQueue: 8,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
    },
  };
}
