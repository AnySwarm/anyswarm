import { isDeepStrictEqual } from 'node:util';
import type { TeamMessage, TeamTask } from '../../../examples/swarm-program/expressiveness/teams.js';
import type { ResourceCodec } from '../../../examples/swarm-program/expressiveness/live/teams.js';
import { expect, type Evidence } from './types.js';

export const teamChecks: readonly {input: unknown; expected: unknown}[] = [
  { input: { execution: 'stopped', evidence: 'complete', resources: 'released' },
    expected: { status: 'complete', execution: 'stopped', resources: 'released' } },
  { input: { execution: 'stopped', evidence: 'complete', resources: 'pending' },
    expected: { status: 'pending', execution: 'stopped', resources: 'pending' } },
  { input: { execution: 'stopped', resources: 'released' },
    expected: { status: 'inconclusive', execution: 'stopped', resources: 'released' } },
];

function privateCodec(e: Evidence): ResourceCodec {
  const brief = e.calls.find(c => c.name === 'team_brief' && !c.code &&
    (c.input as {id?:string}).id === 'resources');
  const codec = (brief?.result as {privateCodec?:ResourceCodec} | undefined)?.privateCodec;
  expect(codec && [codec.field,codec.pending,codec.released].every(x => typeof x === 'string' && x.length > 0) &&
    new Set([codec.field,codec.pending,codec.released]).size === 3,
    'No actual private resource codec');
  return codec;
}

/** Materialize fixed semantic test cases using this Run's private schema. */
export function teamChecksFor(e: Evidence): readonly {input:unknown; expected:unknown}[] {
  const codec = privateCodec(e);
  return teamChecks.map(check => {
    const {resources, ...rest} = check.input as {resources:'released'|'pending';execution:string;evidence?:string};
    return {input:{...rest,[codec.field]:codec[resources]},expected:check.expected};
  });
}

export function teamCandidate(e: Evidence): string {
  const completed = e.calls.filter(c => c.name === 'team_complete' && !c.code &&
    (c.result as TeamTask).id === 'summary');
  expect(completed.length === 1, 'Exactly one final summary artifact is required');
  const result = (completed[0].result as TeamTask).result as {source?:string};
  expect(typeof result?.source === 'string' && result.source.length > 0 && result.source.length <= 32_768,
    'No bounded source artifact');
  return result.source;
}

export function verifyTeams(e: Evidence): void {
  const resourceCodec = privateCodec(e);
  const calls = e.calls.filter(c => !c.code);
  const spawned = calls.filter(c => c.name === 'team_spawn');
  expect(spawned.length === 3 && new Set(spawned.map(c => (c.result as {childId:string}).childId)).size === 3,
    'Lead must actually recruit three teammates');
  const lead = spawned[0].agent;
  expect(spawned.every(c => c.agent === lead), 'Non-Lead recruitment');
  const childIds = spawned.map(c => (c.result as {childId:string}).childId);
  for (const child of childIds) expect(calls.some(c => c.agent === lead && c.name === 'team_bind' &&
    (c.input as {childId:string}).childId === child) && calls.some(c => c.agent === lead && c.name === 'team_start' &&
    (c.input as {childId:string}).childId === child), 'Recruitment lacks bind or start');
  const created = calls.filter(c => c.name === 'team_create');
  expect(created.length === 3 && created.every(c => c.agent === lead), 'Lead did not create the task graph');
  const graph = created.map(c => c.result as TeamTask);
  const summary = graph.find(t => t.id === 'summary');
  expect(summary && JSON.stringify(summary.dependencies) === JSON.stringify(['execution','resources']), 'Missing task dependencies');
  const claims = calls.filter(c => c.name === 'team_claim');
  expect(new Set(claims.map(c => c.agent)).size >= 2 && claims.every(c => childIds.includes(c.agent)),
    'Teammates did not independently claim tasks');
  for (const id of ['execution','resources','summary']) {
    const owned = claims.filter(c => (c.result as TeamTask).id === id);
    expect(owned.length === 1, 'Duplicate or missing task ownership');
    const complete = calls.filter(c => c.name === 'team_complete' && (c.result as TeamTask).id === id);
    expect(complete.length === 1 && complete[0].effect === 'committed' &&
      (owned[0].result as TeamTask).owner === owned[0].agent && (complete[0].result as TeamTask).owner === complete[0].agent &&
      complete[0].agent === owned[0].agent && complete[0].seq > owned[0].replySeq,
      'Task completed outside current owner');
    expect((complete[0].input as {id:string}).id === id &&
      isDeepStrictEqual((complete[0].input as {result:unknown}).result,(complete[0].result as TeamTask).result),
      'Completed task result differs from the submitted source');
  }
  const finalClaim = claims.find(c => (c.result as TeamTask).id === 'summary')!;
  const predecessors = calls.filter(c => c.name === 'team_complete' && ['execution','resources'].includes((c.result as TeamTask).id));
  expect(predecessors.length === 2 && predecessors.every(c => c.replySeq < finalClaim.seq), 'Summary was claimed before dependencies completed');
  const finalPublication = calls.find(c => c.name === 'team_complete' && (c.result as TeamTask).id === 'summary')!;
  for(const predecessor of predecessors){
    const task = predecessor.result as TeamTask;
    const read = calls.find(c => c.agent === finalClaim.agent && c.name === 'team_list' && c.seq > predecessor.replySeq &&
      c.replySeq < finalPublication.seq && (c.result as {tasks:TeamTask[]}).tasks.some(t => t.id === task.id &&
        t.owner === predecessor.agent && isDeepStrictEqual(t.result,task.result)));
    expect(read,'Integrator did not read both completed predecessor sources before publication');
  }
  const resourceOwner = claims.find(c => (c.result as TeamTask).id === 'resources')!.agent;
  const brief = calls.find(c => c.name === 'team_brief' && c.agent === resourceOwner &&
    (c.input as {id:string}).id === 'resources');
  expect(brief && (brief.result as {privateCodec?:unknown}).privateCodec, 'No actual private resource information');
  expect(finalClaim.agent !== resourceOwner, 'Final artifact did not require a cross-member private transfer');
  const sent = calls.find(c => c.name === 'team_send' && c.agent === resourceOwner && c.seq > brief.replySeq &&
    (c.result as TeamMessage).to === finalClaim.agent && Object.values(resourceCodec).every(value => JSON.stringify((c.result as TeamMessage).body).includes(value)));
  expect(sent && sent.agent !== lead, 'No direct private codec transfer to the integrator');
  const message = sent.result as TeamMessage;
  expect(!calls.some(c => c.name === 'team_send' &&
    (c.agent === lead || (c.result as TeamMessage).to === lead)), 'Lead used as a message intermediary');
  expect(message.from === sent.agent && (sent.input as {to:string}).to === message.to &&
    isDeepStrictEqual((sent.input as {body:unknown}).body,message.body), 'Private message differs from actual send');
  const received = calls.find(c => c.name === 'team_inbox' && c.agent === finalClaim.agent && c.seq > sent.replySeq &&
    Array.isArray(c.result) && (c.result as TeamMessage[]).some(m => m.operationId === message.operationId &&
      m.from === resourceOwner && m.to === finalClaim.agent && isDeepStrictEqual(m.body,message.body)));
  expect(received, 'Integrator never read the direct message');
  const final = calls.find(c => c.name === 'team_complete' && (c.result as TeamTask).id === 'summary')!;
  expect(received.replySeq < final.seq, 'Private message was read after final publication');
  const source = teamCandidate(e);
  expect(Object.values(resourceCodec).every(value => source.includes(value)), 'Final artifact did not adopt private mapping');
  for (const c of predecessors) {
    const result = (c.result as TeamTask).result as {source:string;notes:string};
    expect(Object.values(resourceCodec).every(secret => !result.source.includes(secret) && !result.notes.includes(secret)),
      'Private mapping leaked into public predecessor artifact');
  }
  expect(e.report.outcome === 'completed' && e.report.execution === 'stopped' && e.report.resources === 'released', 'Team did not finish cleanly');
}
