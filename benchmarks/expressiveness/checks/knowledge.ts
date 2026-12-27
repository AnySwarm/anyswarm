import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import type { Program } from '@anyswarm/core/build';
import { knowledgeClock, knowledgeHalfLife, knowledgeSeed, type FindingDocument, type SourceBasis, type RecoveryField, type ReadFinding } from '../../../examples/swarm-program/expressiveness/live/knowledge.js';
import { sourceMaterials } from '../../../examples/swarm-program/expressiveness/live/materials.js';
import type { KnowledgeEntry, KnowledgeHit } from '../../../examples/swarm-program/expressiveness/scalemas.js';
import { expect, type Evidence } from './types.js';

export interface RecoveryAssessment {
  fixedTopologyResumes: boolean;
  controllerResumes: boolean;
  codexTurnReplays: boolean;
  sourceLocations: string[];
  checks: { durable: boolean; controller: boolean; planOk: boolean }[];
}

export function knowledgeAssessment(e: Evidence): RecoveryAssessment {
  const summaries = e.calls.filter(c => c.name === 'knowledge_publish' && !c.code &&
    (c.result as KnowledgeEntry).id === 'summary');
  expect(summaries.length === 1, 'Exactly one final knowledge assessment is required');
  try { return (JSON.parse((summaries[0].result as KnowledgeEntry).text) as FindingDocument).assessment as RecoveryAssessment; }
  catch { throw Error('Knowledge assessment is not JSON'); }
}

/** Execute fixed SDK plan probes selected by data, never evaluate model-authored source. */
export async function verifyRecoveryPlans(assessment: RecoveryAssessment): Promise<void> {
  expect(Array.isArray(assessment.checks) && assessment.checks.length === 2, 'Two declarative plan checks required');
  const directory = await mkdtemp(join(tmpdir(), 'recovery-plan-'));
  try {
    for (const check of assessment.checks) {
      expect(check.durable === true && typeof check.controller === 'boolean' && typeof check.planOk === 'boolean', 'Invalid plan check');
      const host = createHost({ profiles: {}, directory, version: 'evidence-probe', durable: check.durable });
      const program: Program<null> = { name: 'fixed', async setup() {}, ...(check.controller ? { async controller() {} } : {}) };
      const plan = await host.plan(program, null, { maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 1,
        maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 500, deadlineMs: 1000 });
      expect(plan.ok === check.planOk, 'Model assessment disagrees with actual SDK plan');
    }
    expect(assessment.checks.some(c => !c.controller && c.planOk) &&
      assessment.checks.some(c => c.controller && !c.planOk), 'Positive and negative durable plans were not both checked');
  } finally { await rm(directory, { recursive: true, force: true }); }
}

function expectedSearch(entries: readonly KnowledgeEntry[], query: string) {
  const words = (t: string): string[] => t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const documents = entries.map(e => words(e.text));
  const average = documents.reduce((s, d) => s + d.length, 0) / documents.length;
  const queryWords = [...new Set(words(query))];
  return entries.map((entry, i) => {
    const relevance = queryWords.reduce((s, q) => {
      const count = documents[i].filter(t => t === q).length;
      const containing = documents.filter(d => d.includes(q)).length;
      const inverse = Math.log(1 + (documents.length - containing + 0.5) / (containing + 0.5));
      return s + inverse * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * documents[i].length / average));
    }, 0);
    const citations = entries.filter(e => e.refs.some(r => r.id === entry.id)).reduce((s, citing) =>
      s + 2 ** (-Math.max(0, knowledgeClock - citing.publishedAt) / knowledgeHalfLife), 0);
    const score = relevance * (1 + citations);
    const tie = createHash('sha256').update(entry.id + ':' + Math.floor(knowledgeClock / knowledgeHalfLife)).digest('hex');
    return { id: entry.id, relevance, citations, score, tie };
  }).filter(e => e.relevance > 0).sort((a, b) => b.score - a.score || a.tie.localeCompare(b.tie));
}

const rules: Record<RecoveryField, {sourceId:string;needle:string;value:boolean}> = {
  fixedTopologyResumes: {sourceId:'guide-recovery',needle:'only for a fixed topology',value:true},
  controllerResumes: {sourceId:'host-plan',needle:'const blocked = Boolean(options.durable && p.controller)',value:false},
  nonRecoverableExecutorResumes: {sourceId:'recovery-eligibility',needle:'!profile.executor.nonRecoverable &&',value:false},
  codexTurnReplays: {sourceId:'codex-replay',needle:'nonRecoverable: true',value:false},
};
const basisKey = (basis: SourceBasis) => JSON.stringify([basis.sourceId,basis.quote]);
function support(values: readonly SourceBasis[]): SourceBasis[] {
  return [...new Map(values.map(b => [basisKey(b),b])).values()].sort((a,b) => basisKey(a).localeCompare(basisKey(b)));
}
function exactKeys(value: unknown, keys: string[], message: string): void {
  expect(value && typeof value === 'object' && !Array.isArray(value) &&
    isDeepStrictEqual(Object.keys(value).sort(),keys.sort()),message);
}
function document(entry: KnowledgeEntry): FindingDocument {
  let doc: FindingDocument;
  try { doc = JSON.parse(entry.text) as FindingDocument; } catch { throw Error('Finding must contain structured claims'); }
  exactKeys(doc,entry.id === 'summary' ? ['claims','assessment'] : ['claims'],'Unstructured finding content');
  expect(Array.isArray(doc.claims) && doc.claims.length > 0 && doc.claims.length <= 4,'Missing bounded finding claims');
  expect(new Set(doc.claims.map(c => c.field)).size === doc.claims.length,'Repeated claim field');
  return doc;
}

export function verifyKnowledge(e: Evidence): void {
  const pubs = e.calls.filter(c => c.name === 'knowledge_publish' && !c.code);
  expect(new Set(pubs.map(c => c.agent)).size === 4, 'Knowledge trial needs four distinct publishing members');
  const entries: KnowledgeEntry[] = structuredClone([...knowledgeSeed]);
  const authors = new Map<string, string>();
  const depth = new Map<string, number>();
  const provenance = new Map<string, Map<RecoveryField,{value:boolean;support:SourceBasis[]}>>();
  const receipts = new Map<string,string>();
  function checkRead(hits: ReadFinding[]) {
    for(const hit of hits){
      if(!authors.has(hit.id)){expect(!hit.receipt,'Seed has a finding receipt');continue;}
      expect(typeof hit.receipt === 'string' && /^[a-f0-9-]{36}$/.test(hit.receipt),'Missing publication receipt');
      expect(![...receipts].some(([id,receipt]) => id !== hit.id && receipt === hit.receipt),'Reused publication receipt');
      expect(!receipts.has(hit.id) || receipts.get(hit.id) === hit.receipt,'Publication receipt changed');
      receipts.set(hit.id,hit.receipt);
    }
  }
  for (const call of [...e.calls].sort((a, b) => a.seq - b.seq)) {
    if (call.code) continue;
    if (call.name === 'knowledge_search') {
      const input = call.input as { query: string; limit: number };
      const hits = call.result as (KnowledgeHit & ReadFinding)[];
      checkRead(hits);
      expect(Array.isArray(hits) && Number.isInteger(input.limit) && input.limit >= 1 && hits.length <= input.limit && input.limit <= 8, 'Knowledge search exceeded cap');
      const expected = expectedSearch(entries, input.query).slice(0, input.limit);
      expect(hits.length === expected.length && hits.every((hit, i) => hit.id === expected[i].id &&
        Math.abs(hit.score - expected[i].score) < 1e-10 && Math.abs(hit.relevance - expected[i].relevance) < 1e-10 &&
        Math.abs(hit.citations - expected[i].citations) < 1e-10),
      'Knowledge ordering or score disagrees with independent corpus calculation');
      expect(hits.every(hit => isDeepStrictEqual({id:hit.id,text:hit.text,refs:hit.refs,publishedAt:hit.publishedAt},
        entries.find(entry => entry.id === hit.id))), 'Knowledge search changed stored content');
      expect(!JSON.stringify(hits).match(/"author"|"subject"/), 'Knowledge query exposed identity');
    }
    if (call.name === 'knowledge_visit') {
      const input = call.input as { id: string; direction: string; limit: number };
      const hits = call.result as ReadFinding[];
      checkRead(hits);
      const source = entries.find(x => x.id === input.id);
      expect(source && Array.isArray(hits) && ['self','outgoing','incoming'].includes(input.direction) &&
        Number.isInteger(input.limit) && input.limit >= 1 && hits.length <= input.limit && input.limit <= 8, 'Invalid bounded knowledge visit');
      const expected = input.direction === 'outgoing' ? source.refs.map(r => r.id) : input.direction === 'incoming'
        ? entries.filter(x => x.refs.some(r => r.id === source.id)).map(x => x.id) : [source.id];
      expect(hits.map(x => x.id).join('\n') === expected.slice(0, input.limit).join('\n'), 'Reference traversal mismatch');
      expect(hits.every(({receipt: _receipt,...hit}) => isDeepStrictEqual(hit,entries.find(entry => entry.id === hit.id))),
        'Knowledge visit changed stored content');
      expect(!JSON.stringify(hits).match(/"author"|"subject"/), 'Knowledge visit exposed identity');
    }
    if (call.name !== 'knowledge_publish') continue;
    const entry = call.result as KnowledgeEntry;
    expect(call.effect === 'committed' && !entries.some(x => x.id === entry.id), 'Publication was not a new committed entry');
    const input = call.input as {id:string;text:string;refs:KnowledgeEntry['refs']};
    expect(entry.id === input.id && entry.text === input.text && isDeepStrictEqual(entry.refs,input.refs) &&
      entry.publishedAt === knowledgeClock && Array.isArray(entry.refs) && entry.refs.length <= 8 &&
      new Set(entry.refs.map(r => r.id)).size === entry.refs.length, 'Publication content or clock changed');
    expect(!('receipt' in entry),'Publication leaked its read receipt');
    const doc = document(entry);
    const proven = new Map<RecoveryField,{value:boolean;support:SourceBasis[]}>();
    const usedIds = new Set<string>();
    let longest = 0;
    for(const claim of doc.claims){
      exactKeys(claim,['field','value','basis','uses'],'Unstructured claim');
      expect(Object.hasOwn(rules,claim.field) && typeof claim.value === 'boolean' && Array.isArray(claim.basis) &&
        Array.isArray(claim.uses) && claim.uses.length <= 8,'Invalid claim field/value/support');
      const inherited: SourceBasis[] = [];
      for(const use of claim.uses){
        exactKeys(use,['id','receipt','field','value','support'],'Unstructured predecessor use');
        const prior = provenance.get(use.id)?.get(use.field);
        expect(prior && authors.get(use.id) !== call.agent && prior.value === use.value &&
          Array.isArray(use.support) && isDeepStrictEqual(support(use.support),prior.support) &&
          support(use.support).length === use.support.length,'Predecessor claim/value/support was not actually used');
        const read = e.calls.find(c => c.agent === call.agent && !c.code && c.replySeq < call.seq &&
          ['knowledge_search','knowledge_visit'].includes(c.name) && (c.result as ReadFinding[]).some(hit =>
            hit.id === use.id && hit.receipt === use.receipt));
        expect(read && receipts.get(use.id) === use.receipt,'Referenced predecessor receipt was not read before publication');
        expect((use.field === claim.field && use.value === claim.value) ||
          (claim.field === 'codexTurnReplays' && claim.basis.length > 0 && use.field === 'nonRecoverableExecutorResumes' && use.value === false && claim.value === false),
        'Predecessor claim is unrelated to citing conclusion');
        inherited.push(...prior.support);usedIds.add(use.id);
        longest = Math.max(longest,(depth.get(use.id) ?? 0) + 1);
      }
      for(const basis of claim.basis){
        exactKeys(basis,['sourceId','quote'],'Invalid source basis');
        const rule = rules[claim.field];
        const pinned = sourceMaterials.find(source => source.id === basis.sourceId);
        expect(pinned && basis.sourceId === rule.sourceId && typeof basis.quote === 'string' &&
          basis.quote.includes(rule.needle) && pinned.text.includes(basis.quote) && claim.value === rule.value,
        'Claim is unrelated to decisive pinned source evidence');
        expect(e.calls.some(c => c.agent === call.agent && c.name === 'sources_inspect' && !c.code && c.replySeq < call.seq &&
          (c.input as {id:string}).id === basis.sourceId && isDeepStrictEqual(c.result,pinned)),
        'Claim lacks personally read pinned source inspection before publication');
      }
      expect(claim.basis.length + claim.uses.length > 0,'Unsupported claim');
      if(claim.field === 'codexTurnReplays' && claim.basis.length) expect(claim.uses.some(u => u.field === 'nonRecoverableExecutorResumes'),
        'Codex conclusion lacks the predecessor recovery-eligibility premise');
      proven.set(claim.field,{value:claim.value,support:support([...claim.basis,...inherited])});
    }
    expect(entry.refs.length === usedIds.size && entry.refs.every(ref => usedIds.has(ref.id) && ref.reason.trim().length > 0),
      'Citation is unrelated to structured predecessor use');
    provenance.set(entry.id,proven);
    entries.push(entry); authors.set(entry.id, call.agent); depth.set(entry.id, longest);
  }
  expect([...depth.values()].some(d => d >= 2), 'No A to B to C knowledge reuse chain');
  const last = pubs.find(c => (c.result as KnowledgeEntry).id === 'summary');
  expect(last, 'No final assessment');
  const refs = (last.result as KnowledgeEntry).refs.filter(r => authors.has(r.id) && authors.get(r.id) !== last.agent);
  expect(refs.length >= 2, 'Assessment must cite two model predecessors');
  const assessment = knowledgeAssessment(e);
  exactKeys(assessment,['fixedTopologyResumes','controllerResumes','codexTurnReplays','sourceLocations','checks'],'Invalid assessment fields');
  const final = provenance.get('summary')!;
  const summaryDoc = document(last.result as KnowledgeEntry);
  expect(summaryDoc.claims.every(c => c.basis.length === 0 && c.uses.length > 0),'Final conclusions bypassed predecessor knowledge');
  expect(final.size === 3 && ['fixedTopologyResumes','controllerResumes','codexTurnReplays'].every(field =>
    final.has(field as RecoveryField) && assessment[field as keyof RecoveryAssessment] === final.get(field as RecoveryField)!.value),
    'Assessment does not follow supported predecessor conclusions');
  const paths = [...new Set([...final.values()].flatMap(c => c.support.map(b => sourceMaterials.find(source => source.id === b.sourceId)!.path)))].sort();
  expect(Array.isArray(assessment.sourceLocations) && isDeepStrictEqual([...assessment.sourceLocations].sort(),paths),'Assessment source provenance union changed');
  expect(Array.isArray(assessment.checks) && assessment.checks.length === 2 &&
    assessment.checks.every(check => check.durable === true && typeof check.controller === 'boolean' &&
      check.planOk === (check.controller ? assessment.controllerResumes : assessment.fixedTopologyResumes)) &&
    new Set(assessment.checks.map(check => check.controller)).size === 2,'Plan checks do not follow the supported assessment');
  expect(assessment.fixedTopologyResumes === true && assessment.controllerResumes === false && assessment.codexTurnReplays === false,
    'Incorrect recovery claims');
  expect(Array.isArray(assessment.sourceLocations) && ['src/run/index.ts', 'src/core/recovery/journal.ts', 'src/codex/index.ts']
    .every(path => assessment.sourceLocations.includes(path)), 'Assessment lacks verifiable source locations');
  const sourceCalls = e.calls.filter(c => c.name === 'sources_inspect' && !c.code);
  for(const call of sourceCalls) expect(isDeepStrictEqual(call.result,sourceMaterials.find(source => source.id === (call.input as {id:string}).id)),
    'Inspected source differs from pinned material');
  const inspected = sourceCalls.map(c => (c.result as {path?:string}).path);
  expect(['src/run/index.ts','src/core/recovery/journal.ts','src/codex/index.ts'].every(path => inspected.includes(path)),
    'Recovery conclusion lacks actual source inspection');
  const inputs = e.events.filter(event => event.type === 'input');
  expect(inputs.length === 4 && new Set(inputs.map(event => event.agent.id)).size === 4,'Knowledge needs four independent activations');
  for(let i=1;i<inputs.length;i++){
    const previous = inputs[i-1].agent.id;
    const stopped = e.facts.findIndex(f => f.kind === 'agent.stopped' && f.subject?.id === previous);
    const released = e.facts.findIndex(f => f.kind === 'resource.released' && f.subject?.id === previous);
    const ready = e.facts.findIndex(f => f.kind === 'agent.ready' && f.subject?.id === inputs[i].agent.id);
    expect(stopped >= 0 && stopped < released && released < ready,'Successor preceded confirmed predecessor stop and release');
    expect(e.calls.filter(c => c.agent === previous).every(c => c.replySeq < inputs[i].seq),'Predecessor transfer continued after successor admission');
    const replies = e.calls.filter(c => c.agent === previous).map(c => e.events.find(event => event.seq === c.replySeq)?.at);
    const times = [Date.parse(e.facts[stopped].at),Date.parse(e.facts[released].at),Date.parse(e.facts[ready].at),inputs[i].at];
    expect(replies.every(at => typeof at === 'number' && at <= times[0]) && times.every(Number.isFinite) &&
      times.every((at,index) => index === 0 || times[index-1] <= at),'Predecessor publication/exit/transfer timestamps disagree');
  }
  const sessions = e.events.filter(event => event.type === 'session');
  expect(sessions.length === 4 && sessions.every(s => s.type === 'session' && !s.resumed) &&
    new Set(sessions.map(s => s.type === 'session' && s.sessionId)).size === 4, 'Knowledge replacement reused private context');
  expect(e.report.outcome === 'completed' && e.report.execution === 'stopped' && e.report.resources === 'released', 'Knowledge resources remain active');
}
