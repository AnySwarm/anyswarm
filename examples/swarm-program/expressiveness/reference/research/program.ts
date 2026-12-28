import {
  defineSwarm,
  type Activation,
  type Agent,
  type Json,
  type ObservationCursor,
} from '@anyswarm/core/build';
import { updates } from '../turns.js';
import { researchMedium } from './medium.js';
import { initial, request } from '../../common.js';
import { operation, type Trial } from '../../live/trial.js';
import { ResearchWorkspace, json, type ResearchOptions } from './workspace.js';

export const researchOperations = [
  'plan',
  'memory',
  'rotate',
  'assign',
  'task',
  'source',
  'publish',
  'findings',
  'evidence',
  'audit',
  'submit',
] as const;
export type ResearchTrialOptions = ResearchOptions & {
  members: string[];
  onMember?: (name: string, agent: Agent) => void;
  initial?: Record<string, Json>;
  autoFinish?: boolean;
  retrieval?: boolean;
};
/** A deployment-neutral Program. The executor/model chooses the plan and tool
 * calls. The Program supplies independent identities, grants and state only. */
export function researchTrial(options: ResearchTrialOptions): Trial & {
  workspace: ResearchWorkspace;
  agents: Map<string, Agent>;
  activateMember: (name: string, input: Json) => Promise<void>;
} {
  const workspace = new ResearchWorkspace(options),
    agents = new Map<string, Agent>(),
    active = new Map<string, Activation>();
  const names = new Map<string, string>();
  let after: ObservationCursor;
  const controllerReady = Promise.withResolvers<void>();
  let activateMember: (name: string, input: Json) => Promise<void>;
  let continuation = 0;
  const managed = researchMedium(workspace, names, researchOperations);
  const program = defineSwarm<null>({
    name: 'public-research-reference',
    async setup(s) {
      const retrieval = options.retrieval
        ? await s.mount(
            'retrieval',
            { adapter: 'retrieval', ownership: 'attached', config: {} },
            request('retrieval'),
          )
        : undefined;
      const medium = await s.mount(
        'research',
        { adapter: 'research', ownership: 'owned', config: {} },
        request('research'),
      );
      for (const name of options.members) {
        const agent = await s.spawn(
          {
            name,
            profile: name === workspace.lead ? 'lead' : name === 'citation' ? 'citation' : 'researcher',
          },
          request('member-' + name),
        );
        agents.set(name, agent);
        names.set(agent.id, name);
        if (name !== workspace.lead && name !== 'citation') workspace.authorize(name, workspace.lead);
        options.onMember?.(name, agent);
        const ops =
          name === workspace.lead
            ? researchOperations.filter((op) => op !== 'audit')
            : name === 'citation'
              ? ['source', 'audit']
              : ['task', 'source', 'publish'];
        await s.bind(agent, medium, [{ topic: 'state', ops }], initial('grant-' + name));
        if (retrieval)
          await s.bind(
            agent,
            retrieval,
            [{ topic: 'state', ops: ['retrieve'] }],
            initial('retrieve-' + name),
          );
      }
      after = (await s.snapshot()).cursor;
      for (const [name, agent] of agents)
        active.set(
          name,
          await s.activate(
            agent,
            options.initial?.[name] ?? { actor: name, question: options.question },
            request('start-' + name),
          ),
        );
    },
    async controller(c) {
      activateMember = async (name, input) => {
        active.set(
          name,
          await c.activate(agents.get(name)!, input, request('external-' + name + '-' + continuation++)),
        );
      };
      controllerReady.resolve();
      for await (const end of updates(c, active, after)) {
        if (end && end.state !== 'settled') throw Error('Research member ' + end.state);
        if (options.autoFinish !== false && end && active.size === 0)
          return c.finish({ findings: workspace.discoveries.length }, request('done'));
      }
    },
  });
  const common = { workspace: 'tools-only' as const };
  return {
    program,
    workspace,
    agents,
    activateMember: async (name, input) => {
      await controllerReady.promise;
      await activateMember(name, input);
    },
    managed: { research: managed },
    roles: {
      lead: {
        ...common,
        instructions:
          'You are LeadResearcher. Write a public task plan to external memory, give each investigator a distinct source and objective, inspect independent findings, and request authority verification only when evidence warrants it. Restore memory after context rotation. Never impersonate a researcher or invent missing evidence.',
        tools: [
          operation('research', 'plan', 'Persist the research plan.', {
            views: { type: 'array', items: { type: 'object' } },
          }),
          operation('research', 'memory', 'Read external research memory.'),
          operation('research', 'rotate', 'Recover external plan without old conversation.'),
          operation('research', 'assign', 'Assign a source only to a live authorized child ID.', {
            child: { type: 'string' },
            document: { type: 'string' },
          }),
          operation('research', 'findings', 'Inspect independently published findings.'),
        ],
      },
      researcher: {
        ...common,
        instructions:
          'Investigate only your independently assigned source. Read it with source and publish a supported finding with exact source evidence. Report unavailable evidence honestly.',
        tools: [
          operation('research', 'task', 'Read your assignment.'),
          operation('research', 'source', 'Retrieve assigned source.', { source: { type: 'string' } }),
          operation('research', 'publish', 'Publish your independently supported finding.', {
            source: { type: 'string' },
            finding: { type: 'string' },
          }),
        ],
      },
      citation: {
        ...common,
        instructions:
          'You are an independent CitationAgent. Check every claim against its actual paragraph; repair wrong citations or mark unsupported claims unverified.',
        tools: [
          operation('research', 'source', 'Inspect original cited paragraphs.', {
            source: { type: 'string' },
          }),
          operation('research', 'audit', 'Audit claim support against originals.', {
            claims: { type: 'array', items: { type: 'object' } },
          }),
        ],
      },
    },
    limits: {
      maxMembers: options.members.length,
      maxConcurrent: Math.min(4, options.members.length),
      maxQueue: 16,
      maxActivations: 32,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
    },
  };
}
