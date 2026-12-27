import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Observation } from '../../../examples/swarm-program/expressiveness/live/continuous.js';
import { sourceDigest } from '../checkpoint.js';
import type { Sample } from '../runner.js';
import { expect, type Evidence } from './types.js';

export function verifyRounds(sample: Sample, e: Evidence) {
  const inputs = e.events.filter(ev => ev.type === 'input');
  const phases = inputs.map(ev => {
    const { phase, round, newcomer, interrupted } = JSON.parse(ev.prompt);
    return { agent: ev.agent.id, id: ev.activation.id, at: ev.at, phase, round, newcomer, interrupted };
  });
  const joined = new Set(phases.map(p => p.agent));
  const retired = new Set(e.calls.filter(c => !c.code && c.name === 'context_retire').map(c => c.agent));
  const boundary = sample.run.startedAt + sample.run.durationMs - 300_000;
  expect(phases.every(p => ['work','final'].includes(p.phase) &&
    (p.phase === 'work' ? p.at < boundary : p.at >= boundary)), 'Round outside work or final window');
  expect(phases.filter(p => p.phase === 'final').length === 4, 'Missing final rounds');
  expect(phases.filter(p => p.round === 1 && !p.newcomer).length === 4, 'Wrong starting membership');
  const settled = new Map(e.facts.filter(f => f.kind === 'activation.settled').map(f => [f.subject!.id, Date.parse(f.at)]));
  const interrupted = new Map(e.facts.filter(f => f.kind === 'activation.failed' || f.kind === 'activation.cancelled')
    .map(f => [f.subject!.id, Date.parse(f.at)]));
  for (const agent of joined) {
    const own = phases.filter(p => p.agent === agent);
    for (const [i, p] of own.entries()) {
      const previous = own[i - 1]?.id;
      const ended = settled.get(previous) ?? interrupted.get(previous);
      expect(p.round === i + 1 && (!i || ended !== undefined && ended <= p.at) &&
        !!p.interrupted === interrupted.has(previous), 'Continuation lacks its own prior terminal event');
      const isFinal = i === own.length - 1 && !retired.has(agent);
      expect(isFinal ? p.phase === 'final' && settled.has(p.id) : p.phase === 'work', 'Missing or unfinished final');
    }
    if (sample.plan.id === 'L2') expect(own.filter(p => p.phase === 'work' && settled.has(p.id)).length >= 2,
      'Fewer than two effective work turns');
  }
  expect(phases.some(p => p.phase === 'work' && p.round > 1 && phases.some(q =>
    q.agent !== p.agent && q.at < p.at && settled.get(q.id)! > p.at)), 'No independent continuation observed');
  return { turns: phases.length, finals: 4, interrupted: interrupted.size };
}

export async function deliveries(sample: Sample, directory: string) {
  if (sample.plan.id !== 'L2') {
    expect(sample.git && sample.git.digest === await sourceDigest(join(directory, 'tree')), 'Git delivery changed');
    return [{ key: 'main', agent: undefined, source: join(directory, 'tree', 'solution') }];
  }
  const latest = new Map<string,string>();
  const agents = new Set(sample.run.events.filter(ev => ev.type === 'input').map(ev => ev.agent.id));
  const checked = new Set<string>();
  let previous = sample.run.startedAt;
  for (const { agent, digest, at } of sample.checkpoints) {
    expect(agents.has(agent) && at >= previous && at <= sample.run.startedAt + sample.run.durationMs,
      'Checkpoint outside the active Run');
    expect(/^[a-f0-9]{64}$/.test(digest), 'Invalid snapshot identity');
    if (!checked.has(digest)) {
      expect(await sourceDigest(join(directory, 'snapshots', digest)) === digest, 'Checkpoint contents changed');
      checked.add(digest);
    }
    latest.set(agent, digest);
    previous = at;
  }
  expect(agents.size === 4 && latest.size === 4, 'Missing individual deadline delivery');
  return [...agents].map((agent, index) => ({
    key: 'member-' + (index + 1), agent, source: join(directory, 'snapshots', latest.get(agent)!),
  }));
}

/** A lead for an independent executable probe. The comment alone cannot establish functional reuse. */
export async function boardTransfer(sample: Sample, e: Evidence, directory: string, id: string, receiver: string) {
  const published = e.calls.find(c => c.name === 'board_write' && c.effect === 'committed' && c.operationId === id);
  expect(published && published.agent !== receiver, 'Missing distinct publisher');
  const entry = published.result as Observation;
  expect(entry.author === published.agent && entry.id === id && entry.argv.length, 'Missing attributed test vector');
  const read = e.calls.find(c => c.name === 'board_read' && !c.code && c.agent === receiver &&
    c.seq > published.replySeq && (c.result as Observation[]).some(observation => isDeepStrictEqual(observation, entry)));
  expect(read, 'No actual return of the observation');
  const time = e.events.find(ev => ev.seq === read.replySeq)!.at;
  const snapshots = sample.checkpoints.filter(s => s.agent === receiver);
  const previous = snapshots.findLast(s => s.at < time);
  const latest = snapshots.at(-1);
  expect(previous && latest && latest.at > time && previous.digest !== latest.digest, 'No distinct before and after checkpoints');
  const before = join(directory, 'snapshots', previous.digest);
  const after = join(directory, 'snapshots', latest.digest);
  async function cited(path: string) {
    for (const file of await readdir(path, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && (await readFile(join(file.parentPath, file.name))).includes(id)) return true;
    }
    return false;
  }
  expect(!await cited(before) && await cited(after), 'Delivered source does not newly cite the returned observation');
  return { before, after, argv: entry.argv, stdin: '' };
}
