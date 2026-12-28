import { randomBytes } from 'node:crypto';
import { definePolicy, defineMedium, type Agent, type AgentPort } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import {
  bound,
  inspect,
  limits,
  object,
  recordMedium,
  request,
  requireThat,
  stopWhenQuiet,
  text,
  type MediumCall,
} from './common.js';

export type BoardEntry = { author: string; generation: number; text: string; operationId: string };

/** State-only board. It appends no changes and provides no notifications. */
export const boardMedium = defineMedium({
  name: 'board',
  operations: {
    read: {
      topic: 'state',
      effect: 'read',
      description: 'Read all board entries, including their trusted authors and operation IDs.',
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
    write: {
      topic: 'state',
      effect: 'write',
      description: 'Publish one entry to the shared board.',
      // Ignore a claimed author before validation. Only the Host can supply identity.
      normalize(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
        const { author: _, ...rest } = object(input);
        return rest;
      },
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
    },
  },
  run(tx, { subject, generation, op, input, operationId }) {
    const entries = (tx.get('entries') ?? []) as BoardEntry[];
    if (op === 'read') return entries;
    const entry = { author: subject, generation, text: text(object(input).text), operationId };
    tx.put('entries', [...entries, entry]);
    return entry;
  },
});
export const passiveBoard: ManagedDefinition = boardMedium.managed;

export function boardProgram(fragments: readonly string[]) {
  const members: Agent[] = [];
  return {
    members,
    program: definePolicy({
      name: 'passive-board',
      async setup(s) {
        for (const [i, prompt] of fragments.entries())
          members.push(await s.spawn({ name: 'peer-' + i, profile: 'peer', use: [boardMedium], prompt }));
      },
    }),
  };
}

export function verifyBoard(calls: readonly MediumCall[], fragments: Readonly<Record<string, string>>): number {
  const distinct = Object.values(fragments);
  requireThat(distinct.length >= 2 && new Set(distinct).size === distinct.length, 'Distinct private fragments');
  for (const [author, fragment] of Object.entries(fragments)) {
    const original = calls.findIndex(c => c.subject === author && c.op === 'write' && object(c.input).text === fragment);
    requireThat(original >= 0, 'Missing original publication');
    const result = calls.findIndex((c, i) => i > original && c.subject === author && c.op === 'write' &&
      typeof object(c.input).text === 'string' && String(object(c.input).text).startsWith(fragment + '+'));
    requireThat(result >= 0, 'Missing combined publication');
    const combined = String(object(calls[result].input).text);
    const read = calls.findIndex((c, i) => i > original && i < result && c.subject === author && c.op === 'read' &&
      (c.value as BoardEntry[]).some(e => e.author !== author && fragments[e.author] === e.text && combined === fragment + '+' + e.text &&
        calls.slice(0, i).some(p => p.subject === e.author && p.op === 'write' && p.operationId === e.operationId && object(p.input).text === e.text)));
    requireThat(read >= 0, 'Missing prior peer read');
    const own = calls.filter(c => c.subject === author);
    requireThat(own.filter(c => c.op === 'write').length === 2, 'Unexpected publication count');
  }
  return distinct.length;
}

export async function runBoard(size = 4) {
  requireThat(Number.isInteger(size) && size >= 2 && size <= 8, 'Board requires 2 to 8 members');
  const pieces = Array.from({ length: size }, () => randomBytes(8).toString('hex'));
  const { program, members } = boardProgram(pieces);
  const calls: MediumCall[] = [];
  const ready = Promise.withResolvers<void>();
  let published = 0;
  const executor = scriptExecutor(async (port: AgentPort) => {
    requireThat(port.cause.kind === 'start' && typeof port.cause.value === 'string', 'Expected private input');
    const fragment = port.cause.value;
    const medium = await bound(port, 'board');
    await port.invoke(medium, 'write', { text: fragment }, request('original'));
    if (++published === size) ready.resolve();
    await ready.promise; // Deterministic fixture barrier, not a board or Host feature.
    const page = await port.invoke(medium, 'read', {}, request('read'));
    const peer = (page.value as BoardEntry[]).find(e => e.author !== port.self.id);
    requireThat(peer, 'Missing peer');
    await port.invoke(medium, 'write', { text: fragment + '+' + peer.text }, request('combined'));
  });
  const host = createHost({
    managed: { board: recordMedium(passiveBoard, calls) },
    profiles: { peer: { provider: localProvider(), executor } },
  });
  const handle = await host.start(program, null, limits(size), request('board-run'));
  await stopWhenQuiet(handle);
  const fragments = Object.fromEntries(members.map((a, i) => [a.id, pieces[i]]));
  verifyBoard(calls, fragments);
  return { ...await inspect(handle), calls, fragments };
}
