import {
  defineSwarm,
  type Activation,
  type Agent,
  type Medium,
  type ObservationCursor,
} from '@anyswarm/core/build';
import { updates } from '../turns.js';
import { researchMedium } from './medium.js';
import { operation, type Trial } from '../../live/trial.js';
import { initial, request } from '../../common.js';
import { ResearchWorkspace, json, type ResearchOptions } from './workspace.js';

export type LiveResearchOptions = ResearchOptions & {
  researchers?: [string, string];
  views: { view: string; source: string }[];
  authority: string;
};
/** Four-seat public research workflow, independent of backend/model/environment.
 * No model is launched here. The caller supplies deployment profiles. */
export function researchLiveTrial(options: LiveResearchOptions): Trial & { workspace: ResearchWorkspace } {
  const lead = options.lead ?? 'lead',
    researchers = options.researchers ?? ['archive-investigator', 'directory-investigator'];
  const workspace = new ResearchWorkspace({ ...options, lead }),
    names = new Map<string, string>(),
    agents = new Map<string, Agent>(),
    active = new Map<string, Activation>();
  let medium: Medium, after: ObservationCursor;
  const ops = [
    'plan',
    'memory',
    'rotate',
    'assign',
    'task',
    'source',
    'publish',
    'findings',
    'submit',
    'citation_task',
    'audit',
    'finish',
  ];
  const managed = researchMedium(workspace, names, ops, true);
  const program = defineSwarm<null>({
    name: 'multisource-research-with-independent-citations',
    async setup(s) {
      medium = await s.mount(
        'research',
        { adapter: 'research', ownership: 'owned', config: {} },
        request('research'),
      );
      for (const name of [lead, ...researchers, 'citation']) {
        const agent = await s.spawn(
          { name, profile: name === lead ? 'lead' : name === 'citation' ? 'citation' : 'researcher' },
          request('member-' + name),
        );
        names.set(agent.id, name);
        agents.set(name, agent);
        if (researchers.includes(name)) workspace.authorize(name, lead);
        const allowed =
          name === lead
            ? ['plan', 'memory', 'rotate', 'assign', 'findings', 'submit', 'finish']
            : name === 'citation'
              ? ['source', 'citation_task', 'audit']
              : ['task', 'source', 'publish'];
        await s.bind(agent, medium, [{ topic: 'state', ops: allowed }], initial('grant-' + name));
      }
      after = (await s.snapshot()).cursor;
      active.set(
        lead,
        await s.activate(
          agents.get(lead)!,
          json({
            question: options.question,
            views: options.views,
            authority: options.authority,
            researchers,
            citationAgent: 'citation',
            requiredSources: options.requiredSources ?? [],
          }),
          request('initial-plan'),
        ),
      );
    },
    async controller(c) {
      const seen = new Map<string, string>();
      let serial = 0;
      const schedule = async (name: string, key: string, input: unknown) => {
        if (active.has(name) || seen.get(name) === key) return;
        const turn = await c.activate(agents.get(name)!, json(input), request('resume-' + serial++));
        active.set(name, turn);
        seen.set(name, key);
      };
      for await (const end of updates(c, active, after)) {
        if (end && end.state !== 'settled')
          throw Error('Research participant ' + end.state + '; no supported completion');
        if (end?.name === lead && workspace.final)
          return c.finish(json(workspace.final), request('verified-answer'));
        for (const name of researchers) {
          const sources = Object.entries(workspace.allocations)
            .filter(([source, owner]) => owner === name && !workspace.completed.includes(source))
            .map(([source]) => source);
          if (sources.length)
            await schedule(name, JSON.stringify(sources), {
              actor: name,
              question: options.question,
              assignedSources: sources,
            });
        }
        if (workspace.report && !workspace.audited)
          await schedule('citation', workspace.draftVersion + '-' + JSON.stringify(workspace.report), {
            actor: 'citation',
            claims: workspace.report,
            instruction:
              'Independently inspect the original paragraphs, audit every claim, repair citations or mark unverified.',
          });
        if (workspace.audited)
          await schedule(
            lead,
            'audited-' + workspace.draftVersion + '-' + JSON.stringify(workspace.audited),
            workspace.audited,
          );
        else if (
          workspace.discoveries.length ||
          workspace.calls.some(
            (row) => row.op === 'source' && (row.value as { status?: string }).status === 'failed',
          )
        )
          await schedule(
            lead,
            'findings-' +
              workspace.discoveries.length +
              '-unavailable-' +
              workspace.calls.filter(
                (row) => row.op === 'source' && (row.value as { status?: string }).status === 'failed',
              ).length,
            {
              actor: lead,
              event:
                'Independent findings changed; inspect research_findings and update the investigation or submit a cited synthesis.',
            },
          );
      }
    },
  });
  const source = operation(
    'research',
    'source',
    'Retrieve only an authorized original source with paragraph positions.',
    { source: { type: 'string' } },
  );
  return {
    program,
    workspace,
    managed: { research: managed },
    roles: {
      lead: {
        workspace: 'tools-only',
        instructions:
          'LeadResearcher: plan the investigation and persist the plan. Generate useful independent subtasks from the question and source catalog. For each chosen investigator, specify its objective, source boundary, permitted tools and return format. Give independent work to available investigators before yielding so retrieval can overlap; choose task scope from evidence rather than a prescribed investigator count. Assign child IDs exactly as given. Inspect independent findings, preserve disagreements and ask a researcher to inspect the authoritative source only if evidence warrants it. Never read source text or impersonate investigators. Synthesize explicit factual claims with source and zero-based paragraph citations, then submit them for the independent CitationAgent. After its audit arrives, call finish with no arguments to deliver the exact audited report. Finish renders each claim with its verification status and corrected citation; unsupported claims retain an explicit unverified label. If the audit needs revision, submit a new draft for independent review before finishing. For required sources, inspect findings and unavailable sources; submit missingSources explicitly and never claim complete coverage when any required source is absent. Finish renders missing evidence as uncertain. End your turn while awaiting evidence; no polling loops.',
        tools: [
          operation('research', 'plan', 'Persist a public investigation plan.', {
            views: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  view: { type: 'string' },
                  objective: { type: 'string' },
                  source: { type: 'string' },
                },
                required: ['view', 'objective', 'source'],
                additionalProperties: false,
              },
            },
          }),
          operation('research', 'memory', 'Recover external plan and completed work.'),
          operation('research', 'rotate', 'Reload plan after context rotation.'),
          operation('research', 'assign', 'Give one source to an authorized independent researcher.', {
            child: { type: 'string' },
            document: { type: 'string' },
            objective: { type: 'string' },
            boundary: { type: 'array', items: { type: 'string' } },
            tools: { type: 'array', items: { type: 'string' } },
            returnFormat: {
              type: 'object',
              properties: {
                finding: { type: 'string' },
                citations: { type: 'array', items: { type: 'string' } },
              },
              required: ['finding', 'citations'],
              additionalProperties: false,
            },
          }),
          operation('research', 'findings', 'Inspect independent discoveries.'),
          operation(
            'research',
            'submit',
            'Send the draft factual claims to an independent CitationAgent. Explicitly acknowledge missing required sources.',
            {
              ...(options.requiredSources
                ? { missingSources: { type: 'array', items: { type: 'string' } } }
                : {}),
              claims: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    text: { type: 'string' },
                    citation: {
                      type: 'object',
                      properties: { source: { type: 'string' }, paragraph: { type: 'integer', minimum: 0 } },
                      required: ['source', 'paragraph'],
                      additionalProperties: false,
                    },
                  },
                  required: ['text', 'citation'],
                  additionalProperties: false,
                },
              },
            },
          ),
          operation(
            'research',
            'finish',
            'Deliver the exact independently audited report with verification labels and citations. Call with no arguments.',
          ),
        ],
      },
      researcher: {
        workspace: 'tools-only',
        instructions:
          'You investigate your own assigned perspective in an independent context. Use task to discover your current uncompleted sources, retrieve them independently, and publish exact supported evidence. Multiple source tools may be called concurrently. End your turn after publishing. Do not inspect another researcher context or invent missing facts.',
        tools: [
          operation('research', 'task', 'Inspect your own pending source assignment.'),
          source,
          operation('research', 'publish', 'Publish your independent evidence verbatim with its source.', {
            source: { type: 'string' },
            finding: { type: 'string' },
          }),
        ],
      },
      citation: {
        workspace: 'tools-only',
        instructions:
          'You are the independent CitationAgent, separate from Lead and researchers. Obtain the actual draft claims, inspect original source paragraphs, check support and correct citations. Use audit to freeze a per-claim verification against original paragraph content. Do not accept a well-formed URL or filename as proof. Preserve unsupported claims as unverified.',
        tools: [
          operation('research', 'citation_task', 'Read the actual Lead draft.'),
          source,
          operation(
            'research',
            'audit',
            'Audit every claim against original paragraphs, repair incorrect references and flag unsupported claims.',
            {
              claims: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    text: { type: 'string' },
                    citation: {
                      type: 'object',
                      properties: { source: { type: 'string' }, paragraph: { type: 'integer', minimum: 0 } },
                      required: ['source', 'paragraph'],
                      additionalProperties: false,
                    },
                  },
                  required: ['text', 'citation'],
                  additionalProperties: false,
                },
              },
            },
          ),
        ],
      },
    },
    limits: {
      maxMembers: 4,
      maxConcurrent: 4,
      maxActivations: 24,
      maxQueue: 8,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
    },
  };
}
