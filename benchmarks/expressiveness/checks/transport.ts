import type { BoardEntry } from '../../../examples/swarm-program/expressiveness/board.js';
import type { Sample } from '../runner.js';
import { sha256 } from '../route.js';
import { expect, type Call, type Evidence } from './types.js';

function verifyConcurrency(sample: Sample, evidence: Evidence) {
  const active = new Map<string, string>();
  const resident = new Set<string>();
  let peakTurns = 0, peakMembers = 0;
  for (const fact of evidence.facts) {
    const id = fact.subject?.id;
    if (fact.kind === 'agent.ready' && id) resident.add(id);
    if (fact.kind === 'resource.released' && id) resident.delete(id);
    if (fact.kind === 'activation.dispatched') {
      expect(id && fact.actorId && !active.has(fact.actorId) && resident.has(fact.actorId), 'Concurrent or unowned turn');
      active.set(fact.actorId, id);
    }
    if (['activation.settled', 'activation.failed', 'activation.cancelled'].includes(fact.kind) && fact.actorId &&
        active.get(fact.actorId) === id) active.delete(fact.actorId);
    peakTurns = Math.max(peakTurns, active.size);
    peakMembers = Math.max(peakMembers, resident.size);
  }
  expect(!resident.size && !active.size, 'Unfinished membership or activation');
  expect(peakTurns <= sample.plan.maxConcurrent && peakMembers <= sample.plan.maxMembers && peakMembers <= 4,
    'Registered capacity exceeded');
  return { peakTurns, peakMembers };
}

/** Look only at a subsequent input that includes a response to an action from this activation. */
export function returnedInTurn(sample: Sample, call: Call) {
  const digest = sha256(JSON.stringify(call.result));
  const at = sample.run.events.find(event => event.seq === call.replySeq)?.at;
  const own = sample.requests.filter(r => r.agent === call.agent && r.activation === call.activation && r.status === 'completed');
  return at !== undefined && own.some(r => r.started >= at && r.results.some(result =>
    result.digest === digest && own.some(previous => previous.started < r.started &&
      previous.actions.some(action => action.id === result.id))));
}

/** These checks require the actual native client. The driver-only unit tests deliberately have no native events. */
export function verifyTransport(sample: Sample, e: Evidence) {
  const { run, requests, plan } = sample;
  const peaks = verifyConcurrency(sample, e);
  expect(run.backend === plan.backend && run.durationMs === plan.durationMs && run.endedAt >= run.startedAt,
    'Session settings differ from the plan');
  const prohibited = new Set(['collaboration', 'spawn_agent', 'spawn_agents_on_csv', 'send_message', 'list_agents', 'team_create_agent']);
  expect(!requests.some(r => r.tools.some(name => prohibited.has(name))), 'Unexpected native team capability');
  const sessionInputs = e.events.filter(ev => ev.type === 'input');
  for (const turn of sessionInputs) {
    const own = e.events.filter(ev => ev.activation.id === turn.activation.id);
    const attempts = requests.filter(r => r.activation === turn.activation.id);
    const actual = attempts.filter(r => r.status === 'completed');
    const names = new Set(attempts.flatMap(r => r.tools));
    const terminal = own.find(ev => ev.type === 'final');
    if (terminal) expect(own.some(ev => ev.type === 'event' && ev.name === 'native.turn' &&
      ev.seq < terminal.seq), 'Missing actual native completion');
    for (const declaration of turn.tools) {
      const visible = plan.backend === 'freehand' ? 'bash' :
        plan.backend === 'dsh' ? 'mcp__anyswarm__' + declaration.name : declaration.name;
      expect(names.has(visible), 'No evidence of the projected tool in the actual client request');
    }
    const native = own.filter(ev => ev.type === 'event' && ev.name === 'native.tool');
    const invoked = own.filter(ev => ev.type === 'call');
    expect(native.length === invoked.length, 'Unpaired native tool event');
    for (const [i, call] of invoked.entries()) {
      const tool = native[i];
      expect(tool.type === 'event' && tool.seq < call.seq && (!i || tool.seq > invoked[i-1].seq) &&
        (tool.data as { name?: string }).name === call.name &&
        typeof (tool.data as { nativeId?: string }).nativeId === 'string', 'Native tool identity or order mismatch');
      expect(actual.some(r => r.started <= call.at && r.actions.length), 'Missing model-initiated action');
    }
    if (plan.id === 'B') {
      expect(turn.tools.map(t => t.name).sort().join('/') === 'board_read/board_write' &&
        !names.has('exec_command') && !own.some(ev => ev.type === 'event' && ev.name === 'native.effect'),
        'Passive board had an additional action channel');
    }
    if (plan.id.startsWith('P')) {
      expect(own.some(ev => ev.type === 'event' && ev.name === 'native.effect'), 'Missing native workspace activity');
      if (/^[a-f0-9]{16}$/.test(turn.prompt)) {
        const peerRead = e.calls.filter(c => c.activation === turn.activation.id && c.name === 'board_read' && !c.code &&
          (c.result as BoardEntry[]).some(entry => entry.author !== c.agent && /^[a-f0-9]{16}$/.test(entry.text)));
        expect(peerRead.some(read => returnedInTurn(sample, read)), 'No peer board result in a subsequent model input');
      }
    }
  }
  return { ...peaks, exactReplies: e.calls.filter(c => !c.code && returnedInTurn(sample, c)).length };
}
