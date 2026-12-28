import { defineSwarm, type Agent, type Medium, type Program } from '@anyswarm/core/build';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { passiveBoard, type BoardEntry } from './board.js';
import { bound, initial, inspect, limits, recordMedium, request, requireThat, stopWhenQuiet, type MediumCall } from './common.js';

export type LegionTurn = { agent: string; phase: 'work' | 'final'; round: number; value: number; readAuthors: string[] };
export type LegionInput = { phase: 'work' | 'final'; round: number; values?: number[] };

/** The Controller supplies lifecycle inputs only. Domain work stays with each member. */
export function legionProgram(values: readonly (readonly number[])[], withBoard: boolean) {
  const members: Agent[] = [];
  const rounds = new Map<string, number>();
  const program: Program<null> = defineSwarm({
    name: 'legion',
    async setup(s) {
      let board: Medium | undefined;
      if (withBoard) board = await s.mount('board', {
        adapter: 'board', ownership: 'owned', config: {},
      }, request('board'));
      for (const [i, input] of values.entries()) {
        const a = await s.spawn({ name: 'peer-' + i, profile: 'peer' }, request('peer-' + i));
        members.push(a);
        rounds.set(a.id, 0);
        if (board) await s.bind(a, board, [{ topic: 'state', ops: ['read', 'write'] }], initial('rights-' + i));
        await s.activate(a, { phase: 'work', round: 1, values: [...input] }, request('first-' + i));
      }
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      let finals = 0;
      let ending = false;
      const settled = new Set<string>();
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Legion member failed');
        if (fact.kind !== 'activation.settled' || !fact.actorId || !fact.subject || settled.has(fact.subject.id)) continue;
        settled.add(fact.subject.id);
        const a = members.find(m => m.id === fact.actorId);
        requireThat(a, 'Unexpected member');
        const count = rounds.get(a.id)! + 1;
        rounds.set(a.id, count);
        if (count === 1) {
          await c.activate(a, { phase: 'work', round: 2 }, request('next-' + a.id));
        } else if (count === 2 && !ending && members.every(m => rounds.get(m.id)! >= 2)) {
          ending = true;
          for (const member of members)
            await c.activate(member, { phase: 'final', round: 3 }, request('final-' + member.id));
        } else if (count === 3 && ++finals === members.length) {
          return c.finish({ members: members.length, rounds: 2, finals }, request('complete'));
        }
      }
    },
  });
  return { program, members };
}

export function verifyLegion(turns: readonly LegionTurn[], members: readonly Agent[], withBoard: boolean) {
  requireThat(turns.length === members.length * 3, 'Unexpected round count');
  for (const a of members) {
    const own = turns.filter(t => t.agent === a.id);
    requireThat(own.length === 3 && own[0].round === 1 && own[1].round === 2 && own[2].round === 3 &&
      own[0].phase === 'work' && own[1].phase === 'work' && own[2].phase === 'final', 'Invalid member rounds');
    if (withBoard) requireThat(own[2].readAuthors.some(id => id !== a.id), 'Missing peer read in final');
    else requireThat(own.every(t => t.readAuthors.length === 0), 'Unexpected shared read');
  }
}

export async function runLegion({ withBoard = false, maxConcurrent = 2, loop = true } = {}) {
  const values = [[2, 5], [8, 10], [11, 13]];
  const { program, members } = legionProgram(values, withBoard);
  const memory = new Map<string, number[]>();
  const calls: MediumCall[] = [];
  const turns: LegionTurn[] = [];
  const executor = scriptExecutor(async port => {
    requireThat(port.cause.kind !== 'change', 'Legion uses explicit lifecycle inputs');
    const input = port.cause.value as LegionInput;
    if (input.values) memory.set(port.self.id, input.values);
    const own = memory.get(port.self.id);
    requireThat(own && own.length === 2, 'Member context was lost');
    let value = input.phase === 'work' ? own[input.round - 1] : Math.max(...own);
    let readAuthors: string[] = [];
    if (withBoard) {
      const board = await bound(port, 'board');
      if (input.phase === 'work') {
        await port.invoke(board, 'write', { text: String(value) }, request('round-' + input.round));
      } else {
        const page = await port.invoke(board, 'read', {}, request('summary'));
        const entries = page.value as BoardEntry[];
        value = Math.max(...entries.map(e => Number(e.text)));
        readAuthors = entries.map(e => e.author);
      }
    }
    turns.push({ agent: port.self.id, phase: input.phase, round: input.round, value, readAuthors });
  });
  const host = createHost({ managed: { board: recordMedium(passiveBoard, calls) },
    profiles: { peer: { provider: localProvider(), executor } } });
  const selected = loop ? program : { name: program.name, setup: program.setup };
  const handle = await host.start(selected, null, { ...limits(3, 9), maxConcurrent }, request('legion-run'));
  if (!loop) await stopWhenQuiet(handle);
  const result = await inspect(handle);
  if (loop) verifyLegion(turns, members, withBoard);
  else requireThat(turns.length === members.length && turns.every(t => t.round === 1), 'Unexpected automatic continuation');
  return { ...result, turns, calls, members };
}
