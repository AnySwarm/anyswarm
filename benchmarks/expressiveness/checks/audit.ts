import { openRecord } from '@anyswarm/core/analysis';
import type { RunEvidence } from '../driver.js';
import type { RequestReceipt } from '../route.js';
import { collectCalls } from './events.js';
import { expect, type Evidence } from './types.js';

/** A retry cannot change the input or follow delivery of any prior attempt. */
export function verifyExchanges(requests: readonly RequestReceipt[]) {
  const exchanges = new Map<string, RequestReceipt>();
  for (const request of requests) {
    const prior = exchanges.get(request.exchange);
    expect(request.exchange && request.attempt === (prior?.attempt ?? 0) + 1 && request.attempt <= 3,
      'Unaccounted model exchange attempt');
    expect(request.forwarded === (request.status === 'completed') &&
      (!request.forwarded || request.terminal === 'completed'), 'Response forwarded without completion');
    if (prior) expect(!prior.forwarded && prior.ended <= request.started && prior.digest === request.digest &&
      prior.agent === request.agent && prior.activation === request.activation &&
      (prior.terminal === undefined || prior.terminal === 'missing' || prior.terminal === 'transient') &&
      (prior.http === undefined || [200,408,429,500,502,503,504].includes(prior.http)) &&
      prior.status !== 'interrupted', 'Replacement after delivery, refusal, interruption or changed intent');
    exchanges.set(request.exchange, request);
  }
}

/** Structural, authority, native-provider and cleanup checks independent of the task result. */
export function audit(run: RunEvidence, requests: readonly RequestReceipt[]): Evidence {
  const reader = openRecord(new TextEncoder().encode(run.record));
  const report = reader.report();
  const facts = [...reader.history()];
  const { events, files, resources } = run;
  expect(reader.verify().verdict === 'consistent', 'Inconclusive or inconsistent Run record');
  expect(run.errors.length === 0 && report.execution === 'stopped' && report.resources === 'released' &&
    !report.unresolved.length && report.evidence === 'complete', 'Incomplete execution, artifacts or cleanup');
  expect(report.outcome === 'completed' || report.outcome === 'cancelled', 'Run failed or expired');
  const agents = new Set(facts.filter(f => f.kind === 'agent.ready').map(f => f.subject!.id));
  for (const id of agents) {
    const inventory = resources.filter(r => r.agent === id);
    expect(inventory.map(r => r.status).join('/') === 'allocated/stopped/released' &&
      new Set(inventory.map(r => r.lease)).size === 1, 'Missing stopped lease or release');
    expect(facts.some(f => f.kind === 'resource.released' && f.subject?.id === id), 'Release not confirmed by Host');
  }
  expect(agents.size > 0 && new Set(resources.map(r => r.lease)).size === agents.size, 'Unexpected or reused resources');
  const activations = new Map(facts.filter(f => f.kind === 'activation.dispatched').map(f => [f.subject!.id, f.actorId]));
  const threads = new Map<string, string>();
  for (const e of events) {
    expect(e.agent.run === report.runId && e.activation.run === report.runId &&
      activations.get(e.activation.id) === e.agent.id && agents.has(e.agent.id), 'Event owner mismatch');
    if (e.type !== 'session') continue;
    const previous = threads.get(e.agent.id);
    expect(e.backend === run.backend && e.resumed === !!previous &&
      (!previous || previous === e.sessionId), 'Inconsistent native thread');
    threads.set(e.agent.id, e.sessionId);
  }
  expect(new Set(threads.values()).size === agents.size, 'Missing or shared native thread');
  verifyExchanges(requests);
  for (const request of requests) {
    expect(activations.get(request.activation) === request.agent && request.model === run.model &&
      request.effort === run.effort && request.started >= run.startedAt &&
      request.started <= run.startedAt + run.durationMs && request.ended >= request.started,
    'Model admission outside registered route or window');
    if (request.responseModel) expect(request.responseModel === run.model ||
      request.responseModel.startsWith(run.model + '-'), 'Provider responded with another model');
  }
  for (const [id, agent] of activations) {
    const own = events.filter(e => e.activation.id === id);
    expect(own.filter(e => e.type === 'input').length === 1 &&
      own.filter(e => e.type === 'session').length === 1, 'Missing turn input or actual session');
    const settled = facts.some(f => f.kind === 'activation.settled' && f.subject?.id === id);
    const actual = requests.filter(r => r.activation === id && r.agent === agent);
    expect(actual.length > 0, 'Missing actual model request');
    if (settled) {
      expect(own.at(-1)?.type === 'final' && own.filter(e => e.type === 'final').length === 1,
        'Settled without final answer');
      expect(actual.some(r => r.status === 'completed' && r.responseModel), 'No confirmed model response');
    }
  }
  const calls = collectCalls(events);
  for (const call of calls) {
    if (call.effect === 'committed')
      expect(run.receipts.some(r => r.operationId === call.operationId && r.effect === 'committed' && r.receiptRef),
        'No independent committed receipt for ' + call.name);
    if (!call.code) expect(events.some(e => e.type === 'input' && e.activation.id === call.activation &&
      e.tools.some(t => t.name === call.name)), 'Successful unadvertised operation');
  }
  return { events, facts, calls, files, report };
}
