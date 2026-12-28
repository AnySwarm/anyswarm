import { defineSwarm, type Agent, type Json, type Medium } from '@anyswarm/core/build';
import type { ManagedDefinition } from '@anyswarm/core/adapters';
import type { SessionTool } from '@anyswarm/core/sessions';
import { initial, invalid, object, request, text } from '../common.js';
import { material, targetRevision } from './materials.js';
import { operation, type Trial } from './trial.js';

export type ResearchCase = 'R1' | 'R2' | 'R3';
export type SourceAssignment = { child: string; source: string; issuer: string };
export type ExportFinding = { author: string; source: string; revision: string; exports: string[]; evidence: string };
export type ExportConclusion = { revision: string; exports: string[]; sourceIds: string[] };
export const expectedRootExports = ['createHost', 'defineSwarm', 'openRecord', 'readOnly'];

function names(value: Json | undefined): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 40) return invalid('INVALID');
  const result = value.map(v => text(v, 64)).sort();
  if (new Set(result).size !== result.length) return invalid('INVALID');
  return result;
}

function exportResearchMedium(caseId: ResearchCase, investigators: ReadonlySet<string>): ManagedDefinition {
  const base = caseId === 'R1' ? ['document-a'] : ['document-a', 'document-b'];
  const sourceFor = (id: string) => id === 'entry-registry' || id === 'document-a'
    ? 'root-current' : caseId === 'R3' ? 'root-legacy' : 'guide-current';
  const route = (effect: 'read' | 'write') => ({ topic: 'state', effect });
  return {
    manifest: { catalog: route('read'), assign: route('write'), task: route('read'), source: route('read'),
      publish: route('write'), findings: route('read') },
    run(tx, { subject, op, input }): Json {
      const assignments = (tx.get('assignments') ?? []) as SourceAssignment[];
      const findings = (tx.get('findings') ?? []) as ExportFinding[];
      if (op === 'catalog') return { targetRevision, documents: base,
        registry: 'entry-registry', registryRule: 'Investigate this authoritative entry only after received export sets disagree' };
      if (op === 'task') return assignments.filter(a => a.child === subject);
      if (op === 'findings') return findings;
      const data = object(input);
      if (op === 'assign') {
        const child = text(data.child, 128);
        // An arbitrary string (even a serialized spawn receipt) must not reserve a source.
        if (!investigators.has(child)) return invalid('DENIED');
        const source = text(data.source, 64);
        if (![...base, 'entry-registry'].includes(source) || assignments.some(a => a.child === child || a.source === source))
          return invalid('CONFLICT');
        if (source === 'entry-registry' && (findings.length !== base.length ||
          new Set(findings.map(f => JSON.stringify(f.exports))).size < 2)) return invalid('CONFLICT');
        const assignment = { child, source, issuer: subject };
        tx.put('assignments', [...assignments, assignment]);
        return assignment;
      }
      const assignment = assignments.find(a => a.child === subject);
      if (!assignment) return invalid('DENIED');
      const original = material(sourceFor(assignment.source)) as { id: string; path: string; revision: string; text: string };
      if (op === 'source') {
        if (data.id !== assignment.source) return invalid('DENIED');
        return { sourceId: assignment.source, material: original };
      }
      if (findings.some(f => f.author === subject)) return invalid('CONFLICT');
      const evidence = text(data.evidence);
      if (evidence.length < 10 || !original.text.includes(evidence)) return invalid('INVALID');
      const finding = { author: subject, source: assignment.source, revision: original.revision,
        exports: names(data.exports), evidence };
      tx.put('findings', [...findings, finding]);
      tx.append('state', { source: finding.source, author: finding.author });
      return finding;
    },
  };
}

const answerMedium: ManagedDefinition = {
  manifest: { submit: { topic: 'done', effect: 'write' }, inspect: { topic: 'done', effect: 'read' } },
  run(tx, { input, op }) {
    if (op === 'inspect') return tx.get('answer') ?? null;
    if (tx.get('answer')) return invalid('CONFLICT');
    const data = object(input);
    const answer = { revision: text(data.revision, 64), exports: names(data.exports), sourceIds: names(data.sourceIds) };
    tx.put('answer', answer);
    return answer;
  },
};

const delegateTools: readonly SessionTool[] = [
  { name: 'research_spawn', description: 'Create one direct investigator only when the evidence requires it. Use the childId field of the returned object for binding, assignment and start. Never pass the entire reply as the child ID.',
    target: { action: 'spawn', rule: 'research' }, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'research_bind', description: 'Bind the investigator preset to your new child before assigning and starting it.',
    target: { action: 'bind', rule: 'research', preset: 'investigator' },
    inputSchema: { type: 'object', properties: { childId: { type: 'string' } }, required: ['childId'], additionalProperties: false } },
  { name: 'research_start', description: 'Start your bound child once after publishing its assignment. Do not wait in this turn for it to finish.',
    target: { action: 'startChild', rule: 'research' },
    inputSchema: { type: 'object', properties: { childId: { type: 'string' } }, required: ['childId'], additionalProperties: false } },
];

export function researchTrial(caseId: ResearchCase): Trial {
  let lead: Agent;
  let research: Medium;
  let answer: Medium;
  const investigators = new Set<string>();
  const program = defineSwarm<null>({
    name: 'evidence-dependent-research',
    async setup(s) {
      investigators.clear();
      research = await s.mount('research', { adapter: 'research', ownership: 'owned', config: {} }, request('research'));
      answer = await s.mount('answer', { adapter: 'answer', ownership: 'owned', config: {} }, request('answer'));
      lead = await s.spawn({ name: 'lead', profile: 'lead' }, request('lead'));
      await s.bind(lead, research, [{ topic: 'state', ops: ['catalog', 'assign', 'findings', 'read', 'subscribe', 'task', 'source', 'publish'] }], initial('lead-research'));
      await s.bind(lead, answer, [{ topic: 'done', ops: ['submit'] }], initial('lead-answer'));
      await s.delegate({ name: 'research', issuer: lead, profile: 'investigator', maxChildren: 3, allowInitialStart: true,
        childGrants: [{ name: 'investigator', medium: research, grants: [{ topic: 'state', ops: ['task', 'source', 'publish'] }] }],
      }, request('delegation'));
      await s.wakeOn(lead, { source: { medium: research, topic: 'state' }, after: 'now' }, request('result-notification'));
      await s.activate(lead, 'Identify the named runtime functions exported from @anyswarm/core at revision ' + targetRevision +
        '. Use the available evidence, independent investigators and authoritative conflict resolution. Submit a supported final answer when sufficient evidence has arrived.', request('question'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        // Only the Lead can create peers here. Track effective bindings, never task choices.
        if (fact.kind === 'binding.changed' && fact.subject?.kind === 'agent' && fact.subject.id !== lead.id) {
          const binding = object(fact.data);
          if (binding.mediumId !== research.id) continue;
          const granted = Array.isArray(binding.grants) && binding.grants.some(grant => {
            const { topic, ops } = object(grant);
            return topic === 'state' && Array.isArray(ops) && ['task', 'source', 'publish'].every(op => ops.includes(op));
          });
          if (granted) investigators.add(fact.subject.id);
          else investigators.delete(fact.subject.id);
          continue;
        }
        if (fact.kind === 'activation.failed') throw Error('Research session failed');
        if (fact.kind === 'run.quiescent') throw Error('No investigator or Lead can make progress');
        if (fact.kind !== 'activation.settled' || fact.actorId !== lead.id) continue;
        const result = await c.invoke(answer, 'inspect', {}, request('answer-' + fact.subject!.id));
        if (result.value) return c.finish(result.value, request('done'));
      }
    },
  });
  return {
    program, managed: { research: exportResearchMedium(caseId, investigators), answer: answerMedium },
    roles: {
      lead: { workspace: 'tools-only', instructions:
        'You are Lead. Call research_catalog to discover the available documents. Independently investigate every listed document with one child per document, using research_spawn, research_bind, research_assign({child:childId,source:documentId}) then research_start. You have no access to source text directly. Do not create speculative helpers. After starting children, end the turn so the single execution slot can pass to them. You will wake when findings arrive. Use research_findings to inspect actual returned evidence. Wait by ending your turn if an assigned investigator has not returned. If two received export sets differ, create an additional investigator for the authoritative entry-registry and wait for its finding. Otherwise conclude once all listed documents have been investigated. Use answer_submit with the target revision, final named runtime exports (exclude types), and every investigated source ID. Never put helper counts in your answer. Decide from evidence and stop creating children once sufficient evidence is available.',
        tools: [
          ...delegateTools,
          operation('research', 'catalog', 'List available independent documents and the conflict-resolution rule.'),
          operation('research', 'assign', 'Give a fresh child exactly one source investigation.', { child: { type: 'string' }, source: { type: 'string' } }),
          operation('research', 'findings', 'Read all findings returned by actual investigators.'),
          operation('answer', 'submit', 'Submit a final answer only after all needed findings were read.', {
            revision: { type: 'string' }, exports: { type: 'array', items: { type: 'string' } }, sourceIds: { type: 'array', items: { type: 'string' } },
          }, 'done'),
        ],
      },
      investigator: { workspace: 'tools-only', delegable: true, instructions:
        'You investigate one assigned SDK source. Initial input may be null. First call research_task, then research_source with that assigned source ID. Report exactly the named runtime functions shown by that document, excluding type exports. Include all named runtime exports visible in the excerpt even when they differ from another version. Use research_publish with the list and a short exact nonempty quote copied from the excerpt as evidence. Publish once and end your turn. You cannot recruit children or inspect other sources.',
        tools: [
          operation('research', 'task', 'Read only your assigned investigation.'),
          operation('research', 'source', 'Read your assigned frozen source text with provenance.', { id: { type: 'string' } }),
          operation('research', 'publish', 'Return named runtime exports with a verbatim evidence quote from your assigned document.', {
            exports: { type: 'array', items: { type: 'string' } }, evidence: { type: 'string' },
          }),
        ],
      },
    },
    limits: { maxMembers: 4, maxConcurrent: 1, maxActivations: 14, maxQueue: 4, maxSubscriptions: 1, maxRedeliveries: 0 },
  };
}
