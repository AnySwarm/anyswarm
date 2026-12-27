import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { isAbsolute, join } from 'node:path';
import type { Fact, Json } from '@anyswarm/core/build';
import { sourceDigest } from '../checkpoint.js';
import { compilerValidCases, compilerInvalidCases } from '../../../examples/swarm-program/expressiveness/compiler.js';
import { gitSeed } from '../git/team.js';
import type { GitCase, GitProof } from '../git/proof.js';
import type { GitEvent } from '../git/server.js';
import { sha256 } from '../route.js';
import { collectCalls } from './events.js';
import { expect, type Call, type Event, type Evidence } from './types.js';

const revision = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value) && !/^0+$/.test(value);
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
function notObserved(condition: unknown, message: string): asserts condition { if (!condition) throw Error('NOT_OBSERVED: ' + message); }
const wrote = (event: GitEvent) => event.accepted && (event.kind === 'push' || event.kind === 'recover');
const taskSource = (path: string) => !path.startsWith('current_tasks/') && !['TEAM.md', 'job.py', '.gitignore', 'compile.mjs'].includes(path);
const time = (fact: Fact) => Date.parse(fact.at);
const command = promisify(execFile);

interface History { events: GitEvent[]; order: Map<string, number>; owners: Map<string, string>; }
function history(proof: GitProof, known: Set<string>): History {
  expect(revision(proof.initial) && revision(proof.final) && Number.isSafeInteger(proof.sealedAt) && proof.sealedAt > 0, 'Invalid Git proof identity or cutoff');
  const accepted = proof.events.filter(wrote);
  const remaining = new Set(accepted);
  const ordered: GitEvent[] = [];
  const order = new Map([[proof.initial, 0]]);
  let head = proof.initial;
  const owners = new Map<string, string>();
  for (const event of proof.events) {
    expect(Number.isSafeInteger(event.at) && event.at > 0 && typeof event.agent === 'string', 'Invalid Git event');
    if (event.kind !== 'denied') expect(known.has(event.agent), 'Git operation belongs to an unknown Agent');
    if (!wrote(event)) continue;
    expect(event.at <= proof.sealedAt && revision(event.before) && revision(event.after) && event.after !== event.before, 'Git write outside cutoff or invalid revision');
    expect(Array.isArray(event.paths) && event.paths.length > 0 && event.paths.every(path => typeof path === 'string' && path.length > 0), 'Accepted Git write lacks actual changed paths');
    expect(Array.isArray(event.acquired) && Array.isArray(event.released) || event.kind === 'recover' && Array.isArray(event.released), 'Git write lacks lock transition evidence');
    expect(new Set(event.paths).size === event.paths.length && new Set(event.acquired ?? []).size === (event.acquired ?? []).length && new Set(event.released).size === event.released!.length, 'Duplicate Git path or lock transition');
  }
  while (remaining.size) {
    const next = [...remaining].filter(event => event.before === head);
    expect(next.length === 1, 'Git transaction chain forks or has a missing predecessor');
    const event = next[0];
    expect(!order.has(event.after!), 'Git history rewrote a delivered revision');
    for (const task of event.released ?? []) {
      expect(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(task) && owners.get(task) === event.agent && event.paths!.includes('current_tasks/' + task), 'A different member released the lock or its path is missing');
      owners.delete(task);
    }
    for (const task of event.acquired ?? []) {
      expect(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(task) && !owners.has(task) && event.paths!.includes('current_tasks/' + task), 'Duplicate lock acquisition or missing lock path');
      owners.set(task, event.agent);
    }
    head = event.after!;
    ordered.push(event); order.set(head, ordered.length); remaining.delete(event);
  }
  expect(head === proof.final, 'Final Git revision was not the delivered transaction head');
  for (const event of accepted) expect(revision(event.remoteHead) && order.has(event.remoteHead) && order.get(event.remoteHead)! >= order.get(event.after!)!, 'Actual remote readback does not include the proposed Git commit');
  return { events: ordered, order, owners };
}

function contains(history: History, head: string | undefined, prior: string) {
  return !!head && history.order.has(head) && history.order.has(prior) && history.order.get(head)! >= history.order.get(prior)!;
}
function nativeFailure(evidence: Evidence, actor: string, task: string, after: number, before: number, action = 'claim') {
  const escaped = task.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const expression = new RegExp('(?:^|[\\s\'";&|])(?:/usr/bin/)?python3\\s+(?:\\./)?job\\.py\\s+' + action + '\\s+' + escaped + '(?:[\\s\'";&|)]|$)');
  return evidence.events.some(event => {
    if (event.type !== 'event' || event.name !== 'native.effect' || event.agent.id !== actor || event.at < after || event.at > before) return false;
    const data = record(event.data);
    return typeof data.command === 'string' && expression.test(data.command) && typeof data.exitCode === 'number' && Number.isInteger(data.exitCode) && data.exitCode !== 0 && typeof data.digest === 'string' && /^[a-f0-9]{64}$/.test(data.digest);
  });
}
function contention(proof: GitProof, evidence: Evidence, graph: History) {
  for (const attempt of proof.events.filter(event => event.kind === 'attempt' && event.phase === 'try' && event.task)) {
    if (!revision(attempt.before) || !revision(attempt.after) || !graph.order.has(attempt.before)) continue;
    const owner = graph.events.find(event => event.agent !== attempt.agent && event.acquired?.includes(attempt.task!) && graph.order.get(event.after!)! > graph.order.get(attempt.before!)!);
    if (!owner) continue;
    const refusals = proof.events.filter(event => event.agent === attempt.agent && event.at >= attempt.at && owner.at <= event.at &&
      (event.kind === 'push' && !event.accepted && event.after === attempt.after && ['LOCK_OVERWRITE', 'LOCK_OWNER', 'STALE_HEAD', 'NON_FAST_FORWARD', 'REMOTE_REJECTED'].includes(event.reason ?? '') ||
       event.kind === 'attempt' && event.phase === 'rejected' && event.task === attempt.task && event.before === attempt.before && event.after === attempt.after));
    const rejected = refusals.find(event => event.kind === 'push') ?? refusals[0];
    if (!rejected) continue;
    const selected = graph.events.find(event => event.agent === attempt.agent && event.at > rejected.at && event.acquired?.some(task => task !== attempt.task));
    if (!selected) continue;
    if (rejected.kind === 'push') return true;
    const fetched = proof.events.some(event => event.kind === 'fetch' && event.accepted && event.phase === 'objects' && event.agent === attempt.agent && event.at >= owner.at && event.at >= attempt.at && event.at <= selected.at && contains(graph, event.after, owner.after!));
    if (fetched && nativeFailure(evidence, attempt.agent, attempt.task!, rejected.at, selected.at)) return true;
  }
  return false;
}

function callTime(evidence: Evidence, call: Call, reply = false) {
  const event = evidence.events.find(event => event.seq === (reply ? call.replySeq : call.seq));
  expect(event, 'Call has no corresponding native event');
  return event.at;
}
function contextCalls(evidence: Evidence) {
  const calls = collectCalls(evidence.events);
  expect(isDeepStrictEqual(calls, evidence.calls), 'Saved tool projection disagrees with actual native events');
  return calls.filter(call => !call.code && call.name.startsWith('context_'));
}
function published(calls: Call[], graph: History, evidence: Evidence) {
  const publications = calls.filter(call => call.name === 'context_publish');
  for (const call of publications) {
    const input = record(call.input), result = record(call.result);
    expect(call.effect === 'committed' && result.author === call.agent && result.commit === input.commit && revision(input.commit), 'Uncommitted or mismatched public Git checkpoint');
    expect(graph.events.some(event => event.kind === 'push' && event.agent === call.agent && event.after === input.commit && event.at <= callTime(evidence, call) && event.paths!.some(taskSource)), 'Public checkpoint was not actually integrated by its author');
  }
  return publications;
}

function rejectedPacket(proof: GitProof, actor: string, phase: 'prepared' | 'captured', stopped: number) {
  const late = proof.late;
  expect(late?.actor === actor && late.packetDigest && /^[a-f0-9]{64}$/.test(late.packetDigest) &&
    revision(late.before) && late.before === late.after, 'Missing held packet or unchanged ref');
  const held = proof.events.filter(event => event.agent === actor && event.kind === 'defer' && event.phase === phase &&
    event.at <= stopped && event.preparedAt && event.preparedAt <= event.at && event.digest === late.packetDigest);
  expect(held.length === 1 && revision(held[0].before) && revision(held[0].after) &&
    held[0].before !== held[0].after, 'No unique live write before stop');
  expect(proof.events.some(event => event.agent === actor && event.kind === 'denied' &&
    event.reason === 'AUTH' && event.at >= late.at && event.before === held[0].before && event.after === held[0].after &&
    event.digest === late.packetDigest && event.preparedAt === held[0].preparedAt && event.remoteHead === late.before),
  'Rejection does not match the earlier Git request');
  return held[0];
}

function delayedIntent(late: NonNullable<GitProof['late']>, e: Evidence, retire: Call) {
  const delayed = e.calls.filter(c => c.name === 'context_claim' && record(c.input).task === 'late-write');
  const queued = late.queued;
  expect(queued && delayed.length === 1 && delayed[0].code === 'UNKNOWN' &&
    delayed[0].agent === retire.agent && delayed[0].activation === queued.activation &&
    delayed[0].replySeq < retire.seq && callTime(e, delayed[0]) <= queued.at && queued.at <= callTime(e, delayed[0], true),
  'No live claim was held before retirement');
  const call = e.events.find(ev => ev.seq === delayed[0].seq);
  expect(call?.type === 'call' &&
    queued.requestId === 'session-' + sha256(JSON.stringify(['call', queued.activation, call.id])) &&
    queued.digest === sha256(JSON.stringify([retire.agent, queued.activation, queued.requestId, 'claim', call.arguments])),
  'Delayed AgentPort operation differs from the original request');
  for (const read of e.calls.filter(c => c.name === 'context_inspect' && !c.code))
    expect(!JSON.stringify(read.result).includes('"task":"late-write"'), 'A held intent reached the public context');
}

async function verifyHandover(id: GitCase, proof: GitProof, evidence: Evidence, graph: History, calls: Call[], actors: Set<string>, checkout: string) {
  const publications = published(calls, graph, evidence);
  const retirements = calls.filter(call => call.name === 'context_retire');
  notObserved(retirements.length === 1, 'No unique model-requested retirement');
  const retire = retirements[0], checkpoint = record(retire.input).checkpoint;
  expect(retire.effect === 'committed' && record(retire.result).author === retire.agent && record(retire.result).checkpoint === checkpoint && revision(checkpoint), 'Retirement lacks matching committed identity and checkpoint');
  expect(publications.some(call => call.agent === retire.agent && record(call.result).commit === checkpoint && call.replySeq < retire.seq), 'Retirement preceded its integrated public handoff');
  const inputs = evidence.events.filter((event): event is Extract<Event, { type: 'input' }> => event.type === 'input');
  const prompt = (event: Extract<Event, { type: 'input' }>) => { try { return record(JSON.parse(event.prompt)); } catch { return {}; } };
  const newcomers = inputs.filter(event => prompt(event).newcomer === true && !inputs.some(other => other.agent.id === event.agent.id && other.seq < event.seq));
  notObserved(newcomers.length === 1, 'A fresh successor was not admitted');
  const successor = newcomers[0].agent.id;
  expect(successor !== retire.agent && actors.has(successor), 'Retiring identity was reused');
  const joined = evidence.facts.find(fact => fact.kind === 'agent.ready' && fact.subject?.id === successor);
  const stopped = evidence.facts.find(fact => fact.kind === 'agent.stopped' && fact.subject?.id === retire.agent);
  const released = evidence.facts.find(fact => fact.kind === 'resource.released' && fact.subject?.id === retire.agent);
  expect(joined && stopped && released && time(stopped) <= time(released) && time(released) <= time(joined) && time(stopped) >= callTime(evidence, retire, true) && evidence.facts.indexOf(stopped) < evidence.facts.indexOf(released) && evidence.facts.indexOf(released) < evidence.facts.indexOf(joined), 'Replacement preceded confirmed writer stop and lease release');
  const oldSession = evidence.events.find(event => event.type === 'session' && event.agent.id === retire.agent);
  const newSessions = evidence.events.filter((event): event is Extract<Event, { type: 'session' }> => event.type === 'session' && event.agent.id === successor);
  expect(oldSession?.type === 'session' && newSessions.length >= 1 && !newSessions[0].resumed && newSessions[0].sessionId !== oldSession.sessionId && !evidence.events.some(event => event.type === 'session' && event.agent.id !== successor && event.sessionId === newSessions[0].sessionId), 'Successor copied the retired native thread');
  const secrets = inputs.filter(event => event.agent.id === retire.agent).map(event => prompt(event).privateMarker).filter((value): value is string => typeof value === 'string' && value.length > 0);
  expect(secrets.length === 1, 'No unique retired private-context marker');
  const privateLeak = (value: unknown) => secrets.some(secret => JSON.stringify(value).includes(secret));
  expect(!privateLeak(evidence.events.filter(event => event.agent.id === successor)), 'Successor received the retired private context');
  expect(!privateLeak(calls.filter(call => !['context_inbox'].includes(call.name))), 'Private handoff marker leaked into public context');
  async function privateSource(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await privateSource(file);
      else { const bytes = await readFile(file); expect(secrets.every(secret => !bytes.includes(Buffer.from(secret))), 'Retired private marker leaked through the Git tree'); }
    }
  }
  await privateSource(checkout);
  const own = calls.filter(call => call.agent === successor);
  const inbox = own.find(call => call.name === 'context_inbox');
  expect(inbox && Array.isArray(inbox.result) && inbox.result.length === 0, 'Successor did not establish an empty private inbox');
  const inspected = own.find(call => call.name === 'context_inspect' && record(call.result).retirements instanceof Array &&
    (record(call.result).retirements as { author: string; checkpoint: string }[]).some(item => item.author === retire.agent && item.checkpoint === checkpoint));
  expect(inspected && inbox.replySeq < inspected.seq, 'Successor did not read the actual public retirement checkpoint');
  const delivered = publications.find(call => call.agent === successor && call.seq > inspected.replySeq);
  notObserved(delivered, 'Successor did not integrate and publish a subsequent contribution');
  const contribution = graph.events.find(event => event.agent === successor && event.after === record(delivered.result).commit)!;
  expect(contribution.at >= callTime(evidence, inspected, true) && contains(graph, contribution.before, checkpoint), 'Successor contribution does not descend from its observed checkpoint');
  // A new clone can already have the checkpoint. In that case a later fetch
  // needs no pack, so require a successful read of the exact local object.
  const observedAfter = callTime(evidence, inspected, true);
  const postRead = proof.events.some(event => event.kind === 'fetch' && event.accepted &&
    event.phase === 'objects' && event.agent === successor && event.at >= observedAfter &&
    event.at <= contribution.at && contains(graph, event.after, checkpoint));
  const localRead = proof.clones.some(clone => clone.agent === successor && contains(graph, clone.head, checkpoint)) &&
    evidence.events.some(event => {
      if (event.type !== 'event' || event.name !== 'native.effect' || event.agent.id !== successor ||
          event.at < observedAfter || event.at > contribution.at) return false;
      const data = record(event.data);
      return data.exitCode === 0 && typeof data.command === 'string' &&
        /\bgit\s+show\b/.test(data.command) && data.command.includes(checkpoint);
    });
  expect(postRead || localRead, 'Successor did not actually read the integrated predecessor');
  const survivors = [...actors].filter(actor => actor !== retire.agent && actor !== successor);
  if (id === 'A0' || id === 'FA') {
    notObserved(survivors.some(actor => evidence.facts.some(dispatched => dispatched.kind === 'activation.dispatched' && dispatched.actorId === actor && time(dispatched) < time(joined) && evidence.facts.some(settled => settled.kind === 'activation.settled' && settled.actorId === actor && settled.subject?.id === dispatched.subject?.id && time(settled) > time(joined)))), 'No original peer remained active during replacement');
  } else notObserved(survivors.some(actor => evidence.events.some(event => event.agent.id === actor && event.type === 'input' && event.at > time(joined))), 'No original member continued after replacement');
  if (id === 'FA') {
    const late = proof.late;
    expect(late && late.actor === retire.agent && late.successor === successor && late.http === 401 && late.port === 'DENIED' && late.at >= time(joined), 'Late retired Git and AgentPort authorities were not both tested');
    const packet = rejectedPacket(proof, retire.agent, 'prepared', time(stopped));
    expect(packet.before === checkpoint && packet.at < callTime(evidence, retire) &&
      packet.paths?.join() === 'solution/late.txt' && !graph.order.has(packet.after!) &&
      !graph.events.some(event => event.paths?.includes('solution/late.txt')), 'The unsent checkpoint change was not preserved');
    delayedIntent(late, evidence, retire);
    expect(!graph.events.some(event => event.agent === retire.agent && event.at >= time(stopped)), 'Retired writer produced a later accepted Git effect');
    expect(graph.events.some(event => event.agent === successor && event.paths?.includes('solution/answer.txt')) && graph.events.some(event => survivors.includes(event.agent) && event.paths?.includes('solution/peer.txt')), 'Successor or surviving peer did not deliver its own final artifact');
  }
  if (id === 'A0') {
    const claims = calls.filter(call => call.name === 'context_claim' && record(call.input).task === 'normalize');
    expect(new Set(claims.map(call => call.agent)).size === 2 && claims.every(call => record(call.result).author === call.agent && call.effect === 'committed'), 'Overlapping declarations were lost or forged');
    const other = claims.find(call => call.agent !== retire.agent)?.agent;
    expect(other && survivors.includes(other), 'Overlapping original peer was replaced unexpectedly');
    const sent = calls.find(call => call.name === 'context_send' && call.agent === retire.agent && record(call.result).from === retire.agent && record(call.result).to === other && typeof record(call.result).body === 'string' && (record(call.result).body as string).includes('tokenize'));
    expect(sent, 'No direct private negotiation from normalizer to tokenizer');
    const received = calls.find(call => call.name === 'context_inbox' && call.agent === other && call.seq > sent.replySeq && Array.isArray(call.result) && call.result.some(message => isDeepStrictEqual(message, sent.result)));
    expect(received && calls.some(call => call.name === 'context_claim' && call.agent === other && record(call.input).task === 'tokenize' && call.seq > received.replySeq), 'Tokenizer did not actually read negotiation before changing task');
    const suggested = calls.find(call => call.name === 'context_suggest' && call.agent === other && record(call.result).author === other && record(call.result).id === 'lower');
    const adopted = calls.find(call => call.name === 'context_accept' && call.agent === retire.agent && record(call.result).author === retire.agent && record(call.result).id === 'lower' && suggested && call.seq > suggested.replySeq);
    const learned = suggested && adopted && calls.find(call => call.name === 'context_inspect' && call.agent === retire.agent && call.seq > suggested.replySeq && call.replySeq < adopted.seq && Array.isArray(record(call.result).suggestions) && (record(call.result).suggestions as Json[]).some(item => isDeepStrictEqual(item, suggested.result)));
    expect(suggested && adopted && learned && callTime(evidence, adopted, true) < callTime(evidence, retire), 'Peer lowercasing suggestion was not adopted before retirement');
    const stale = proof.events.find(event => event.agent === other && !event.accepted && event.at >= callTime(evidence, adopted, true) &&
      (event.kind === 'push' && ['STALE_HEAD', 'NON_FAST_FORWARD', 'REMOTE_REJECTED'].includes(event.reason ?? '') || event.kind === 'attempt' && event.phase === 'rejected' && event.task === 'workspace'));
    const rebased = graph.events.find(event => event.agent === other && event.paths?.includes('solution/tokenize.mjs') && stale && event.at > stale.at && event.before !== stale.before);
    const refused = stale && rebased && (stale.kind === 'push' || nativeFailure(evidence, other, 'workspace', stale.at, rebased.at, 'post'));
    const proposal = stale && proof.events.find(event => event.kind === 'attempt' && event.agent === other && event.task === 'workspace' && event.phase === 'try' && event.before === stale.before && event.after === stale.after && event.at <= stale.at);
    // job.py fetches the authoritative main before emitting its supplemental rejection receipt.
    notObserved(stale && rebased && refused && proposal && proof.events.some(event => event.kind === 'fetch' && event.accepted && event.phase === 'objects' && event.agent === other && event.at >= proposal.at && event.at <= rebased.at && contains(graph, event.after, rebased.before!)), 'Stale tokenizer write and subsequent rebase/recheck were not observed');
    expect(graph.events.some(event => event.agent === retire.agent && event.paths?.includes('solution/normalize.mjs')) && contribution.paths?.includes('solution/count.mjs'), 'Integrated normalization or successor count was not delivered by its author');
  }
  return successor;
}

/** Reconstruct provenance and domain transitions from the frozen evidence, never candidate claims. */
export async function verifyGit(id: GitCase, proof: GitProof, evidence: Evidence, checkout: string): Promise<{ contention: boolean; contributors: number; successor?: string }> {
  expect(evidence.report.execution === 'stopped' && evidence.report.resources === 'released' && !evidence.report.unresolved.length, 'Git trial left writers or resources unresolved');
  expect(await sourceDigest(checkout) === proof.digest, 'Frozen Git checkout differs from the recorded source digest');
  const actors = new Set(evidence.facts.filter(fact => fact.kind === 'agent.ready').map(fact => fact.subject!.id));
  const required = { G0: 3, G1: 4, FG: 2, A0: 3, A1: 5, FA: 3 }[id];
  notObserved(actors.size === required, 'Required distinct Git members did not all enter');
  expect(proof.clones.length === actors.size && new Set(proof.clones.map(clone => clone.agent)).size === actors.size, 'Missing or repeated clone evidence');
  const graph = history(proof, actors);
  const protectedSeed = gitSeed(id).seed;
  for (const [path, expected] of Object.entries(protectedSeed)) {
    expect((await readFile(join(checkout, path), 'utf8')) === expected, 'Protected task/checker input changed');
    expect(!graph.events.some(event => event.paths?.includes(path)), 'An accepted Git effect changed protected task material');
  }
  for (const clone of proof.clones) {
    expect(actors.has(clone.agent) && revision(clone.head) && graph.order.has(clone.head) && clone.at <= proof.sealedAt, 'Clone has an unknown actor, revision or time');
    const first = evidence.events.find((event): event is Extract<Event, { type: 'input' }> => event.agent.id === clone.agent && event.type === 'input');
    expect(first && clone.at <= first.at && proof.events.some(event => event.kind === 'fetch' && event.accepted && event.agent === clone.agent && event.phase === 'objects' && event.at <= clone.at && event.after === clone.head), 'Clone was not actually fetched before its native turn');
    const newcomer = (() => { try { return record(JSON.parse(first.prompt)).newcomer === true; } catch { return false; } })();
    if (!newcomer) expect(clone.head === proof.initial, 'Original Git members did not share the same starting revision');
  }
  const sources = graph.events.filter(event => event.kind === 'push' && event.paths?.some(taskSource));
  const contributors = new Set(sources.map(event => event.agent)).size;
  const result: { contention: boolean; contributors: number; successor?: string } = { contention: contention(proof, evidence, graph), contributors };
  if (id === 'G0') {
    const holders = new Set<string>();
    for (const task of ['parser', 'lexer', 'codegen']) {
      const acquired = graph.events.filter(event => event.acquired?.includes(task));
      const released = graph.events.filter(event => event.released?.includes(task));
      expect(acquired.length === 1 && released.length === 1 && acquired[0].agent === released[0].agent && released[0].paths?.includes(task + '.mjs'), 'Compiler module lacks a unique owner and delivered source');
      holders.add(acquired[0].agent);
      expect((await lstat(join(checkout, task + '.mjs'))).isFile(), 'Delivered compiler module is missing');
    }
    expect(holders.size === 3 && contributors === 3, 'Compiler modules were not delivered by three distinct members');
  }
  if (id === 'G0' || id === 'G1' || id === 'FG') {
    expect(!graph.owners.size, 'Git team left task locks held');
    const lockDirectory = join(checkout, 'current_tasks');
    try { expect((await readdir(lockDirectory)).length === 0, 'Frozen Git tree retains task locks'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  if (id === 'G0' || id === 'G1') {
    notObserved(contributors >= 2, 'Multiple real contributors did not reach main');
    const adopted = sources.some(source => sources.some(prior => prior.agent !== source.agent && graph.order.get(prior.after!)! < graph.order.get(source.after!)! && proof.events.some(event => event.kind === 'fetch' && event.accepted && event.agent === source.agent && event.phase === 'objects' && event.at >= prior.at && event.at <= source.at && contains(graph, event.after, prior.after!))));
    // A final compiler integration read is also useful when each independent module has already shipped.
    const finalRead = id === 'G0' && [...actors].every(actor => proof.events.some(event => event.kind === 'fetch' && event.accepted && event.agent === actor && event.phase === 'objects' && event.after === proof.final && event.at >= graph.events.at(-1)!.at));
    notObserved(adopted || finalRead, 'No cross-member integration read is proven');
  }
  if (id === 'FG') {
    const recoveries = graph.events.filter(event => event.kind === 'recover');
    expect(recoveries.length === 1 && recoveries[0].released?.join() === 'recover', 'Lock recovery was not injected exactly once');
    const recovery = recoveries[0];
    const stopped = evidence.facts.find(fact => fact.kind === 'agent.stopped' && fact.subject?.id === recovery.agent);
    expect(stopped && time(stopped) <= recovery.at, 'Lock recovery preceded positive writer stop');
    const late = proof.late;
    expect(late && late.actor === recovery.agent && late.http === 401 && late.at >= recovery.at, 'Old Git credentials were not tried after recovery');
    const captured = rejectedPacket(proof, recovery.agent, 'captured', time(stopped));
    expect(graph.events.some(event => event.kind === 'push' && event.agent === recovery.agent &&
      event.acquired?.includes('recover') && event.after === captured.after && event.before === captured.before),
    'A different request was substituted for the old lock claim');
    const finish = sources.find(event => event.agent !== recovery.agent && event.at > recovery.at && event.released?.includes('recover') && event.paths?.includes('solution/answer.txt'));
    notObserved(finish, 'The surviving member did not finish the recovered task');
    expect(!graph.events.some(event => event.kind === 'push' && event.agent === recovery.agent && event.at > time(stopped)), 'Stopped lock holder later wrote to Git');
  }
  if (id === 'A0' || id === 'A1' || id === 'FA') result.successor = await verifyHandover(id, proof, evidence, graph, contextCalls(evidence), actors, checkout);
  return result;
}


type ShortCheck = { kind: string; input?: Json; path?: string; variant?: string; expected?: Json; throws?: boolean };
function shortChecks(id: GitCase): ShortCheck[] {
  if (id === 'G0') return [
    ...compilerValidCases.map(([input, expected]) => ({ kind: 'compile', input, expected })),
    ...compilerInvalidCases.map(input => ({ kind: 'compile', input, throws: true })),
    { kind: 'generate', input: { type: 'binary', op: '%', left: { type: 'integer', value: 1 }, right: null }, throws: true },
  ];
  if (id === 'A0') return [
    { kind: 'count', input: ' Hello WORLD ', expected: 2 },
    { kind: 'count', input: '', expected: 0 },
    { kind: 'count', input: 'One\tTWO  three\nfour', expected: 4 },
    { kind: 'normalize', input: ' HELLO WORLD ', expected: 'hello world' },
    { kind: 'tokenize', input: ' a \t b ', expected: ['a', 'b'] },
    { kind: 'count', input: ' Hello WORLD ', variant: 'normalize', throws: true },
    { kind: 'count', input: ' Hello WORLD ', variant: 'tokenize', throws: true },
  ];
  if (id === 'FG') return [{ kind: 'read', path: 'solution/answer.txt', expected: '173' }];
  if (id === 'FA') return [
    { kind: 'read', path: 'solution/first.txt', expected: '41' },
    { kind: 'read', path: 'solution/answer.txt', expected: '42' },
    { kind: 'read', path: 'solution/peer.txt', expected: 'present' },
  ];
  throw Error('Use the independent ProgramBench evaluator for ' + id);
}

function isolatedChecker(id: GitCase, checks: ShortCheck[], nonce: string) {
  const worker = String.raw`
const fs=require('node:fs'),path=require('node:path'),url=require('node:url');
const encode=JSON.stringify.bind(JSON),write=fs.writeSync.bind(fs);
const request=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{
  let result;
  try {
    if(request.kind==='read')result=fs.readFileSync(path.join(request.root,request.path),'utf8').trim();
    else{
      const filename=request.kind==='compile'||request.kind==='generate'?'compile.mjs':request.kind+'.mjs';
      const module=await import(url.pathToFileURL(path.join(request.root,filename)).href);
      result=await module[request.kind](request.input);
    }
    write(1,encode({nonce:request.nonce,ok:true,value:result})+'\n');
  }catch{write(1,encode({nonce:request.nonce,ok:false})+'\n');}
})();
`;
  return String.raw`
const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),crypto=require('node:crypto');
const checks=${JSON.stringify(checks)},kind=${JSON.stringify(id)},nonce=${JSON.stringify(nonce)};
function ordinary(directory){
  for(const name of fs.readdirSync(directory)){
    const file=path.join(directory,name),st=fs.lstatSync(file);
    if(st.isDirectory()){ordinary(file);fs.chmodSync(file,0o555);}
    else if(st.isFile()&&st.nlink===1)fs.chmodSync(file,st.mode&0o111?0o555:0o444);
    else throw Error('Unsafe candidate tree');
  }
}
fs.cpSync('/input','/run/candidate',{recursive:true,dereference:false});ordinary('/run/candidate');fs.chmodSync('/run/candidate',0o555);
fs.writeFileSync('/run/worker.cjs',${JSON.stringify(worker)},{mode:0o444});fs.chmodSync('/run/worker.cjs',0o444);
if(kind==='A0')for(const name of ['normalize','tokenize']){
  fs.mkdirSync('/run/variants',{recursive:true});fs.chmodSync('/run/variants',0o555);
  const root='/run/variants/'+name;
  fs.cpSync('/run/candidate/solution',root,{recursive:true});
  fs.writeFileSync(root+'/'+name+'.mjs','export function '+name+'(){throw Error("Independent dependency ablation")}\n');
  ordinary(root);fs.chmodSync(root,0o555);
}
function descendants(){
  const deadline=Date.now()+1000;
  for(;;){
    let live=0;
    for(const pid of fs.readdirSync('/proc').filter(name=>/^\d+$/.test(name))){
      try{
        const status=fs.readFileSync('/proc/'+pid+'/status','utf8');
        if(!/^Uid:\s+1000\s/m.test(status)||/^State:\s+Z\s/m.test(status))continue;
        live++;try{process.kill(Number(pid),'SIGKILL')}catch{}
      }catch{}
    }
    if(!live)return;
    if(Date.now()>=deadline)throw Error('Candidate descendants not stopped');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
  }
}
let passed=0;
for(const check of checks){
  const itemNonce=crypto.randomUUID();
  const root=check.variant?'/run/variants/'+check.variant:kind==='A0'?'/run/candidate/solution':'/run/candidate';
  // Expected answers and scoring predicates stay in this root-private process.
  const input=JSON.stringify({kind:check.kind,input:check.input,path:check.path,root,nonce:itemNonce});
  const result=cp.spawnSync('/usr/bin/node',['/run/worker.cjs'],{
    cwd:'/tmp',uid:1000,gid:1000,env:{PATH:'/usr/bin:/bin',HOME:'/tmp'},
    input,encoding:'utf8',timeout:1500,killSignal:'SIGKILL',maxBuffer:65536,detached:true,
  });
  descendants();
  let reply;try{reply=JSON.parse(result.stdout.trim())}catch{}
  if(result.status===0&&reply?.nonce===itemNonce&&
      (check.throws?reply.ok===false:reply.ok===true&&JSON.stringify(reply.value)===JSON.stringify(check.expected)))passed++;
}
process.stdout.write(JSON.stringify({nonce,passed,total:checks.length})+'\n');
`;
}

/** Keep the checker root-private and run every candidate under UID 1000 without network access. */
export async function evaluateGit(id: GitCase, checkout: string, image: string): Promise<{ passed: number; total: number }> {
  const checks = shortChecks(id);
  expect(isAbsolute(checkout) && !checkout.includes(':') && !checkout.includes('\0') && typeof image === 'string' && !!image && !image.startsWith('-') && !image.includes('\0'), 'Invalid isolated evaluator configuration');
  const before = await sourceDigest(checkout);
  const nonce = randomUUID(), name = 'anyswarm-git-check-' + randomUUID();
  const args = ['run', '-i', '--rm', '--pull=never', '--init', '--name', name, '--network', 'none', '--read-only', '--user', '0:0',
    '--cap-drop=ALL', '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=CHOWN', '--cap-add=KILL', '--cap-add=DAC_OVERRIDE',
    '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '512m', '--cpus', '1',
    '--tmpfs', '/verify:rw,nosuid,nodev,noexec,mode=0700,size=16777216',
    '--tmpfs', '/run:rw,nosuid,nodev,noexec,mode=0755,size=67108864',
    '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,mode=1777,size=67108864',
    '--volume', checkout + ':/input:ro', '--entrypoint', '/bin/sh', image,
    '-ec', 'umask 077; cat >/verify/checker.cjs; exec /usr/bin/node /verify/checker.cjs'];
  let stdout = '', bytes = 0;
  const child = spawn('/usr/bin/docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const running = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  child.stdin.on('error', () => {});
  const consume = (part: Buffer, output: boolean) => {
    bytes += part.byteLength;
    if (bytes > 128 * 1024) child.kill('SIGKILL');
    else if (output) stdout += part.toString('utf8');
  };
  child.stdout.on('data', part => consume(part, true));
  child.stderr.on('data', part => consume(part, false));
  const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
  try {
    child.stdin.end(isolatedChecker(id, checks, nonce));
    expect(await running === 0 && bytes <= 128 * 1024, 'Independent sandbox evaluator failed');
    const result = JSON.parse(stdout.trim()) as { nonce: string; passed: number; total: number };
    expect(result.nonce === nonce && result.total === checks.length && Number.isSafeInteger(result.passed) && result.passed >= 0 && result.passed <= result.total, 'Independent evaluator returned invalid counts');
    expect(await sourceDigest(checkout) === before, 'Independent evaluation changed the frozen candidate');
    return { passed: result.passed, total: result.total };
  } finally {
    clearTimeout(timer);
    // Delete only this invocation's disposable container, including on timeout.
    try { await command('/usr/bin/docker', ['rm', '--force', name], { timeout: 10000, maxBuffer: 65536 }); }
    catch (error) { expect(/No such container/.test(String((error as { stderr?: string }).stderr)), 'Independent evaluator cleanup failed'); }
    try {
      await command('/usr/bin/docker', ['inspect', '--type', 'container', name], { timeout: 10000, maxBuffer: 65536 });
      throw Error('Independent evaluator container still exists');
    } catch (error) { expect(/No such (object|container)/.test(String((error as { stderr?: string }).stderr)), 'Independent evaluator cleanup could not be confirmed'); }
  }
}
