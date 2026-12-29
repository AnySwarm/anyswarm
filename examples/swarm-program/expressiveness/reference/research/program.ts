import { defineMedium, definePolicy, type Agent, type Json, type Swarm } from '@anyswarm/core/build';
import { researchMedium } from './medium.js';
import { operation, type Trial } from '../../live/trial.js';
import { ResearchWorkspace, type ResearchOptions } from './workspace.js';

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
    agents = new Map<string, Agent>();
  const names = new Map<string, string>();
  const managed = researchMedium(workspace, names, researchOperations);
  const common = { workspace: 'tools-only' as const };
  const roles = {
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
  };
  const research = defineMedium({
    name: 'research',
    managed,
    tools: [],
    roleTools: { lead: roles.lead.tools, researcher: roles.researcher.tools, citation: roles.citation.tools },
    grants: [{ topic: 'state', ops: researchOperations }],
    roles: {
      lead: researchOperations.filter((op) => op !== 'audit'),
      researcher: ['task', 'source', 'publish'],
      citation: ['source', 'audit'],
    },
  });
  const retrieval = options.retrieval
    ? defineMedium({
        name: 'retrieval',
        attached: 'retrieval',
        tools: [],
        grants: [{ topic: 'state', ops: ['retrieve'] }],
      })
    : undefined;
  const ready = Promise.withResolvers<Swarm>();
  const program = definePolicy({
    name: 'public-research-reference',
    ...(options.autoFinish !== false
      ? { until: 'initial-turns' as const, result: () => ({ findings: workspace.discoveries.length }) }
      : {}),
    async setup(s) {
      for (const name of options.members) {
        const profile = name === workspace.lead ? 'lead' : name === 'citation' ? 'citation' : 'researcher';
        if (profile === 'researcher') workspace.authorize(name, workspace.lead);
        const agent = await s.spawn({
          name,
          profile,
          use: [research.forRole(profile), ...(retrieval ? [retrieval.only('retrieve')] : [])],
          prompt: options.initial?.[name] ?? { actor: name, question: options.question },
        });
        agents.set(name, agent);
        names.set(agent.id, name);
        options.onMember?.(name, agent);
      }
    },
    async onEvent(s, event) {
      if (event.kind === 'open') ready.resolve(s);
    },
  });
  return {
    program,
    workspace,
    agents,
    activateMember: async (name: string, input: Json) => {
      const swarm = await ready.promise;
      const agent = agents.get(name);
      if (!agent) throw Error('Unknown Research member');
      await swarm.input({ ...agent, name }, input);
    },
    managed: { research: managed },
    roles,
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
