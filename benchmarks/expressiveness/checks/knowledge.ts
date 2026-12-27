import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import type { Program } from '@anyswarm/core/build';
import { knowledgeClock, knowledgeHalfLife, knowledgeSeed } from '../../../examples/swarm-program/expressiveness/live/knowledge.js';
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
  try { return JSON.parse((summaries[0].result as KnowledgeEntry).text) as RecoveryAssessment; }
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

export function verifyKnowledge(e: Evidence): void {
  const pubs = e.calls.filter(c => c.name === 'knowledge_publish' && !c.code);
  expect(new Set(pubs.map(c => c.agent)).size === 4, 'Knowledge trial needs four distinct publishing members');
  const entries: KnowledgeEntry[] = structuredClone([...knowledgeSeed]);
  const authors = new Map<string, string>();
  const depth = new Map<string, number>();
  for (const call of [...e.calls].sort((a, b) => a.seq - b.seq)) {
    if (call.code) continue;
    if (call.name === 'knowledge_search') {
      const input = call.input as { query: string; limit: number };
      const hits = call.result as KnowledgeHit[];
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
      const hits = call.result as KnowledgeEntry[];
      const source = entries.find(x => x.id === input.id);
      expect(source && Array.isArray(hits) && ['self','outgoing','incoming'].includes(input.direction) &&
        Number.isInteger(input.limit) && input.limit >= 1 && hits.length <= input.limit && input.limit <= 8, 'Invalid bounded knowledge visit');
      const expected = input.direction === 'outgoing' ? source.refs.map(r => r.id) : input.direction === 'incoming'
        ? entries.filter(x => x.refs.some(r => r.id === source.id)).map(x => x.id) : [source.id];
      expect(hits.map(x => x.id).join('\n') === expected.slice(0, input.limit).join('\n'), 'Reference traversal mismatch');
      expect(hits.every(hit => isDeepStrictEqual(hit,entries.find(entry => entry.id === hit.id))),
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
    let longest = 0;
    for (const ref of entry.refs) {
      expect(entries.some(x => x.id === ref.id) && ref.reason.trim().length > 0, 'Invalid knowledge reference');
      if (!authors.has(ref.id) || authors.get(ref.id) === call.agent) continue;
      const read = e.calls.find(c => c.agent === call.agent && !c.code && c.replySeq < call.seq &&
        ['knowledge_search', 'knowledge_visit'].includes(c.name) && (c.result as KnowledgeEntry[]).some(x => x.id === ref.id));
      expect(read, 'Referenced predecessor was not read before publication');
      longest = Math.max(longest, (depth.get(ref.id) ?? 0) + 1);
    }
    entries.push(entry); authors.set(entry.id, call.agent); depth.set(entry.id, longest);
  }
  expect([...depth.values()].some(d => d >= 2), 'No A to B to C knowledge reuse chain');
  const last = pubs.find(c => (c.result as KnowledgeEntry).id === 'summary');
  expect(last, 'No final assessment');
  const refs = (last.result as KnowledgeEntry).refs.filter(r => authors.has(r.id) && authors.get(r.id) !== last.agent);
  expect(refs.length >= 2, 'Assessment must cite two model predecessors');
  const assessment = knowledgeAssessment(e);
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
  const sessions = e.events.filter(event => event.type === 'session');
  expect(sessions.length === 4 && sessions.every(s => s.type === 'session' && !s.resumed) &&
    new Set(sessions.map(s => s.type === 'session' && s.sessionId)).size === 4, 'Knowledge replacement reused private context');
  expect(e.report.execution === 'stopped' && e.report.resources === 'released', 'Knowledge resources remain active');
}
