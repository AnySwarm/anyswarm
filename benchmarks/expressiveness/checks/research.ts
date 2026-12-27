import { isDeepStrictEqual } from 'node:util';
import type { ExportConclusion, ExportFinding, SourceAssignment, ResearchCase } from '../../../examples/swarm-program/expressiveness/live/research.js';
import { sourceMaterials, targetRevision } from '../../../examples/swarm-program/expressiveness/live/materials.js';
import { expect, type Evidence } from './types.js';

export function verifyResearch(caseId: ResearchCase, e: Evidence): void {
  const successful = e.calls.filter(c => !c.code);
  const expected = caseId === 'R1' ? 1 : caseId === 'R2' ? 2 : 3;
  const spawns = successful.filter(c => c.name === 'research_spawn');
  const binds = successful.filter(c => c.name === 'research_bind');
  const starts = successful.filter(c => c.name === 'research_start');
  expect(spawns.length === expected && binds.length === expected && starts.length === expected, 'Wrong evidence-dependent helper count');
  const helpers = spawns.map(c => (c.result as { childId: string }).childId);
  expect(new Set(helpers).size === expected, 'Research reused a helper identity');
  const lead = spawns[0]?.agent;
  expect(lead && spawns.every(c => c.agent === lead), 'Only Lead may recruit investigators');
  const catalog = successful.find(c => c.agent === lead && c.name === 'research_catalog');
  expect(catalog && catalog.replySeq < spawns[0].seq &&
    isDeepStrictEqual((catalog.result as {documents:string[]}).documents,caseId === 'R1' ? ['document-a'] : ['document-a','document-b']),
    'Lead did not inspect the source catalog before delegation');
  const assignments = successful.filter(c => c.name === 'research_assign');
  const findings = successful.filter(c => c.name === 'research_publish');
  expect(assignments.length === expected && findings.length === expected, 'Missing actual assignments or findings');
  for (const child of helpers) {
    const born = spawns.find(c => (c.result as {childId:string}).childId === child)!;
    const bind = binds.find(c => (c.input as {childId:string}).childId === child);
    const assignment = assignments.find(c => (c.result as SourceAssignment).child === child);
    const start = starts.find(c => (c.input as {childId:string}).childId === child);
    const read = successful.find(c => c.agent === child && c.name === 'research_source');
    const publish = findings.find(c => c.agent === child);
    expect(bind && assignment && start && read && publish && born.replySeq < bind.seq && bind.replySeq < assignment.seq &&
      assignment.replySeq < start.seq && start.replySeq < read.seq && read.replySeq < publish.seq, 'Investigator did not follow authorized source execution');
    const source = read.result as {sourceId:string;material:{text:string;revision:string}};
    const finding = publish.result as ExportFinding;
    const expectedMaterial = sourceMaterials.find(s => s.id === (finding.source === 'document-b'
      ? caseId === 'R3' ? 'root-legacy' : 'guide-current' : 'root-current'));
    expect(isDeepStrictEqual(source.material,expectedMaterial), 'Investigator source differs from pinned material');
    const root = ['createHost','defineSwarm','openRecord','readOnly'];
    const expectedNames = finding.source === 'document-b' && caseId === 'R3'
      ? [...root,'createRuntime','recoverRuntime','createHarnessSession'].sort() : root;
    expect(isDeepStrictEqual(finding.exports,expectedNames),'Investigator reported incorrect source exports');
    expect(source.sourceId === finding.source && source.material.revision === finding.revision &&
      source.material.text.includes(finding.evidence), 'Finding lacks source provenance');
    expect(publish.effect === 'committed' && finding.author === child, 'Finding author mismatch');
    const submitted = publish.input as {exports:string[];evidence:string};
    expect(isDeepStrictEqual([...submitted.exports].sort(),finding.exports) && submitted.evidence === finding.evidence,
      'Published finding differs from the investigator submission');
  }
  const conclusion = successful.filter(c => c.name === 'answer_submit');
  expect(conclusion.length === 1 && conclusion[0].effect === 'committed' && conclusion[0].agent === lead, 'Missing unique Lead conclusion');
  const answer = conclusion[0].result as ExportConclusion;
  const exports = [...answer.exports].sort();
  expect(JSON.stringify(exports) === JSON.stringify(['createHost','defineSwarm','openRecord','readOnly']) &&
    answer.revision === targetRevision, 'Incorrect target SDK exports');
  expect(answer.sourceIds.length === expected && assignments.every(c => answer.sourceIds.includes((c.result as SourceAssignment).source)),
    'Final answer omitted investigated sources');
  const reads = successful.filter(c => c.agent === lead && c.name === 'research_findings');
  for(const read of reads) {
    const observed = read.result as ExportFinding[];
    expect(Array.isArray(observed) && new Set(observed.map(f => f.author)).size === observed.length &&
      observed.every(f => findings.some(p => p.replySeq < read.seq && p.agent === f.author && isDeepStrictEqual(p.result,f))),
    'Lead finding view does not match published evidence');
  }
  expect(reads.some(c => c.replySeq < conclusion[0].seq && (c.result as ExportFinding[]).length === expected), 'Lead concluded before reading all helper findings');
  if (caseId === 'R3') {
    const third = spawns[2];
    const conflict = reads.find(c => c.replySeq < third.seq && (c.result as ExportFinding[]).length === 2 &&
      new Set((c.result as ExportFinding[]).map(f => JSON.stringify(f.exports))).size === 2);
    expect(conflict, 'Third investigator was created before Lead received conflicting evidence');
    expect((assignments[2].result as SourceAssignment).source === 'entry-registry', 'Third investigation did not check authority');
  }
  const dispatched = e.facts.filter(f => f.kind === 'activation.dispatched');
  expect(dispatched.some(f => f.actorId === lead) && helpers.every(id => dispatched.some(f => f.actorId === id)), 'Helper did not actually execute');
  let active = 0;
  for (const fact of e.facts) {
    if (fact.kind === 'activation.dispatched') active++;
    if (['activation.settled','activation.failed'].includes(fact.kind)) active--;
    expect(active <= 1, 'Research exceeded its one execution slot');
  }
  expect(e.report.outcome === 'completed' && e.report.resources === 'released', 'Research did not finish and clean up');
}
