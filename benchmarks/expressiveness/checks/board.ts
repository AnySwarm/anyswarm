import { createHash } from 'node:crypto';
import type { BoardEntry } from '../../../examples/swarm-program/expressiveness/board.js';
import { expect, type Event, type Evidence } from './types.js';

function inputs(e: Evidence) {
  return e.events.filter((x): x is Extract<Event, { type: 'input' }> => x.type === 'input');
}

function final(e: Evidence, activation: string) {
  const matches = e.events.filter(x => x.type === 'final' && x.activation.id === activation);
  expect(matches.length === 1 && matches[0].type === 'final', 'Missing unique final answer');
  return matches[0].text.trim();
}

export function verifyExchange(mode: 'board' | 'pair', e: Evidence) {
  const pair = mode === 'pair';
  const first = inputs(e).filter(x => /^[a-f0-9]{16}$/.test(x.prompt));
  const originals = new Map(first.map(x => [x.agent.id, x.prompt]));
  expect(originals.size === (pair ? 2 : 4) && new Set(originals.values()).size === originals.size, 'Private inputs');
  expect(inputs(e).length === 4 && !e.facts.some(f => f.kind.startsWith('subscription.')), 'Unexpected activation or wake');
  expect(e.report.outcome === 'cancelled', 'Expected an operator stop after quiescence');
  for (const x of first) {
    const id = x.agent.id;
    const own = e.calls.filter(c => c.agent === id && !c.code);
    const writes = own.filter(c => c.name === 'board_write' && c.effect === 'committed');
    expect(writes.length === 2 && writes.every(w => w.activation === x.activation.id), 'Missing in-turn publication');
    const [one, two] = writes.map(w => w.result as BoardEntry);
    expect(one.author === id && two.author === id && one.text === x.prompt, 'Untrusted original or author');
    const read = own.find(c => c.name === 'board_read' && c.activation === x.activation.id &&
      c.seq > writes[0].replySeq && c.replySeq < writes[1].seq &&
      (c.result as BoardEntry[]).some(entry =>
        entry.author !== id && entry.text === originals.get(entry.author) && two.text === one.text + '+' + entry.text &&
        e.calls.some(p => p.name === 'board_write' && p.agent === entry.author && p.seq < c.replySeq &&
          p.operationId === entry.operationId && (p.result as BoardEntry).text === entry.text)));
    expect(read, 'No prior read of another member’s committed original');
    if (!pair) continue;
    const second = inputs(e).find(i => i.agent.id === id && i.seq > writes[1].replySeq);
    expect(second && !second.prompt.includes(one.text), 'Missing independent second activation');
    const result = e.files.find(f => f.agent === id && f.path === 'result.txt');
    const receipt = e.files.find(f => f.agent === id && f.path === 'receipt.txt');
    const digest = createHash('sha256').update(two.text).digest('hex');
    expect(result?.content === two.text && receipt?.content.trim() === digest &&
      final(e, second.activation.id) === digest, 'Wrong frozen bytes or digest');
  }
}

export function verifyLoop(board: boolean, e: Evidence) {
  const prompts = inputs(e);
  const people = new Set(prompts.map(p => p.agent.id));
  expect(people.size === 3 && prompts.length === 9 && e.report.outcome === 'completed', 'Expected nine rounds');
  expect(!e.facts.some(f => f.kind.startsWith('subscription.')), 'Unrequested board wake');
  const writes = e.calls.filter(c => c.name === 'board_write' && !c.code);
  expect(board ? writes.length === 6 : !e.calls.length, 'Wrong sharing conditions');
  const pairs: number[][] = [];
  for (const agent of people) {
    const own = prompts.filter(p => p.agent.id === agent);
    const [first, next, last] = own.map(p => JSON.parse(p.prompt));
    expect(own.length === 3 && first.phase === 'work' && next.phase === 'work' && last.phase === 'final' &&
      first.round === 1 && next.round === 2 && last.round === 3 && !next.values && !last.values, 'Wrong loop sequence');
    pairs.push(first.values);
    for (let i = 0; i < 2; i++) {
      const activation = own[i].activation.id;
      const value = String(first.values[i]);
      expect(final(e, activation) === value, 'Lost private turn context');
      if (board) expect(writes.some(w => w.activation === activation && w.agent === agent &&
        (w.result as BoardEntry).text === value), 'Missing round contribution');
    }
    const activation = own[2].activation.id;
    if (board) expect(e.calls.some(c => c.activation === activation && c.name === 'board_read' && !c.code &&
      writes.every(w => w.replySeq < c.seq && (c.result as BoardEntry[]).some(b => b.author === w.agent &&
        b.operationId === w.operationId && b.text === (w.result as BoardEntry).text))), 'Final did not read all contributions');
    expect(final(e, activation) === String(board ? 13 : Math.max(...first.values)), 'Wrong final maximum');
  }
  expect(pairs.map(pair => pair.join(',')).sort().join('/') === '10,4/2,5/6,13', 'Wrong inputs');
}

export function verifyLostReply(e: Evidence, dropped: string) {
  const writes = e.calls.filter(c => c.name === 'board_write' && c.effect === 'committed');
  const repeated = writes.filter(c => c.operationId === dropped);
  expect(repeated.length === 2 && repeated[0].agent === repeated[1].agent &&
    repeated[0].replySeq < repeated[1].seq, 'Did not recover the dropped receipt');
  for (const first of inputs(e).filter(i => /^[a-f0-9]{16}$/.test(i.prompt))) {
    const original = writes.find(w => w.activation === first.activation.id && (w.result as BoardEntry).text === first.prompt);
    expect(original && final(e, first.activation.id).includes(original.operationId!), 'Missing confirmed first publication');
    const read = e.calls.find(c => c.agent === first.agent.id && c.activation !== first.activation.id &&
      c.name === 'board_read' && (c.result as BoardEntry[]).filter(b => b.author === c.agent && b.text === first.prompt).length === 1);
    expect(read && writes.some(w => w.activation === read.activation && w.seq > read.replySeq &&
      (w.result as BoardEntry).text === 'seen:' + original.operationId), 'No subsequent progress');
  }
  expect(inputs(e).length === 4 && new Set(writes.map(w => w.operationId)).size === 4 &&
    new Set(writes.map(w => w.agent)).size === 2, 'Duplicate or missing business effects');
}
