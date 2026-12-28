import { createHash } from 'node:crypto';
import { defineSwarm, type Agent, type Json, type Medium } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { bound, initial, inspect, integer, invalid, limits, object, recordMedium, request,
  requireThat, text, type MediumCall } from './common.js';

export type KnowledgeReference = { id: string; reason: string };
export type KnowledgeEntry = { id: string; text: string; refs: KnowledgeReference[]; publishedAt: number };
export type KnowledgeHit = KnowledgeEntry & { relevance: number; citations: number; score: number };
const tokens = (value: string): string[] => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const tie = (id: string, tick: number) => createHash('sha256').update(id + ':' + tick).digest('hex');

/** Small BM25 plus exponentially decayed incoming citations. Identity stays in Host records. */
export function createKnowledgeMedium({ now = Date.now, halfLifeMs = 60_000, citationWeight = 1 } = {}): ManagedDefinition {
  requireThat(Number.isFinite(halfLifeMs) && halfLifeMs > 0 && Number.isFinite(citationWeight) && citationWeight >= 0,
    'Invalid knowledge ranking settings');
  const route = (effect: 'read' | 'write') => ({ topic: 'state', effect });
  return {
    manifest: { publish: route('write'), search: route('read'), visit: route('read') },
    run(tx, { op, input }) {
      const entries = (tx.get('entries') ?? []) as KnowledgeEntry[];
      const data = object(input);
      const at = now();
      if (!Number.isFinite(at) || at < 0) return invalid('INVALID');
      if (op === 'publish') {
        const id = text(data.id, 64);
        if (entries.some(e => e.id === id)) return invalid('CONFLICT');
        if (!Array.isArray(data.refs) || data.refs.length > 8) return invalid('INVALID');
        const refs = data.refs.map(ref => {
          const r = object(ref);
          const target = text(r.id, 64);
          if (target === id || !entries.some(e => e.id === target)) return invalid('CONFLICT');
          return { id: target, reason: text(r.reason, 1024) };
        });
        if (new Set(refs.map(r => r.id)).size !== refs.length) return invalid('INVALID');
        const entry = { id, text: text(data.text), refs, publishedAt: at };
        tx.put('entries', [...entries, entry]);
        return entry;
      }
      const limit = integer(data.limit ?? 8, 1, 8);
      if (op === 'visit') {
        const id = text(data.id, 64);
        const found = entries.find(e => e.id === id);
        if (!found) return invalid('INVALID');
        if (data.direction === undefined || data.direction === 'self') return [found];
        if (data.direction === 'outgoing') return found.refs.map(r => entries.find(e => e.id === r.id)!).slice(0, limit);
        if (data.direction === 'incoming') return entries.filter(e => e.refs.some(r => r.id === id)).slice(0, limit);
        return invalid('INVALID');
      }
      const query = tokens(text(data.query, 256));
      if (!query.length) return invalid('INVALID');
      const corpus = entries.map(e => tokens(e.text));
      const average = corpus.reduce((n, t) => n + t.length, 0) / (corpus.length || 1);
      const ranked: KnowledgeHit[] = entries.map((entry, i) => {
        let relevance = 0;
        for (const word of new Set(query)) {
          const frequency = corpus[i].filter(t => t === word).length;
          const documents = corpus.filter(doc => doc.includes(word)).length;
          const idf = Math.log(1 + (corpus.length - documents + 0.5) / (documents + 0.5));
          relevance += idf * frequency * 2.2 / (frequency + 1.2 * (0.25 + 0.75 * corpus[i].length / (average || 1)));
        }
        const citations = entries.filter(e => e.refs.some(r => r.id === entry.id)).reduce((weight, e) =>
          weight + 2 ** (-Math.max(0, at - e.publishedAt) / halfLifeMs), 0);
        return { ...entry, relevance, citations, score: relevance * (1 + citationWeight * citations) };
      });
      const tick = Math.floor(at / halfLifeMs);
      ranked.sort((a, b) => b.score - a.score || tie(a.id, tick).localeCompare(tie(b.id, tick)));
      return ranked.filter(e => e.relevance > 0).slice(0, limit);
    },
  };
}

export const knowledgeOps = ['publish', 'search', 'visit'] as const;

export function verifyKnowledgeReuse(calls: readonly MediumCall[]) {
  const second = calls.find(c => c.op === 'publish' && object(c.input).id === 'right');
  const final = calls.find(c => c.op === 'publish' && object(c.input).id === 'sum');
  requireThat(second && final && second.subject !== final.subject, 'Missing distinct contributors');
  const beforeSecond = calls.slice(0, calls.indexOf(second));
  requireThat(beforeSecond.some(c => c.op === 'search' && c.subject === second.subject &&
    (c.value as KnowledgeHit[]).some(e => e.id === 'left')), 'Missing search adoption');
  const beforeFinal = calls.slice(0, calls.indexOf(final));
  const visited = new Set(beforeFinal.filter(c => c.op === 'visit' && c.subject === final.subject)
    .flatMap(c => (c.value as KnowledgeEntry[]).map(e => e.id)));
  requireThat(visited.has('left') && visited.has('right'), 'Missing reference visit');
  const output = final.value as KnowledgeEntry;
  requireThat(output.text === 'compiler contribution total 12' && output.refs.length === 2 &&
    output.refs.some(r => r.id === 'left') && output.refs.some(r => r.id === 'right'), 'Invalid referenced result');
}

export async function runScaleMAS() {
  const calls: MediumCall[] = [];
  let at = 1000;
  let value = 0;
  let searchSize = 0;
  const host = createHost({ managed: { knowledge: recordMedium(createKnowledgeMedium({ now: () => at }), calls) },
    profiles: { peer: { provider: localProvider(), executor: scriptExecutor(async port => {
      const medium = await bound(port, 'knowledge');
      requireThat(port.cause.kind !== 'change', 'Expected fresh member context');
      const stage = port.cause.value;
      if (stage === 0) {
        await port.invoke(medium, 'publish', { id: 'left', text: 'compiler contribution value 5', refs: [] }, request('publish'));
      } else if (stage === 1) {
        const result = await port.invoke(medium, 'search', { query: 'compiler contribution value', limit: 8 }, request('search'));
        const hits = result.value as KnowledgeHit[];
        searchSize = hits.length;
        requireThat(hits.some(e => e.id === 'left'), 'Predecessor was not searchable');
        await port.invoke(medium, 'publish', { id: 'right', text: 'compiler contribution value 7',
          refs: [{ id: 'left', reason: 'Reuse the previous contribution as the first operand' }] }, request('publish'));
      } else {
        const outgoing = await port.invoke(medium, 'visit', { id: 'right', direction: 'outgoing', limit: 8 }, request('follow'));
        const current = await port.invoke(medium, 'visit', { id: 'right', direction: 'self', limit: 8 }, request('read'));
        const entries = [...outgoing.value as KnowledgeEntry[], ...current.value as KnowledgeEntry[]];
        value = entries.reduce((n, entry) => n + Number(entry.text.match(/value (\d+)/)?.[1]), 0);
        await port.invoke(medium, 'publish', { id: 'sum', text: 'compiler contribution total ' + value,
          refs: entries.map(e => ({ id: e.id, reason: 'Use value from ' + e.id + ' in the total' })) }, request('publish'));
      }
    }) } } });
  let knowledge: Medium;
  let current: Agent;
  const program = defineSwarm<null>({
    name: 'scalemas',
    async setup(s) {
      knowledge = await s.mount('knowledge', { adapter: 'knowledge', ownership: 'owned', config: {} }, request('knowledge'));
      for (let i = 0; i < 9; i++) await s.invoke(knowledge, 'publish', {
        id: 'seed-' + i, text: 'compiler contribution background ' + i, refs: [],
      }, request('seed-' + i));
      current = await s.spawn({ name: 'peer-0', profile: 'peer' }, request('peer-0'));
      await s.bind(current, knowledge, [{ topic: 'state', ops: knowledgeOps }], initial('rights-0'));
      await s.activate(current, 0, request('start-0'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      let stage = 0;
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Knowledge member failed');
        if (fact.kind !== 'activation.settled') continue;
        const retired = await c.stop(current, request('retire-' + stage));
        requireThat(retired.status === 'confirmed', 'Member has not stopped');
        if (++stage === 3) return c.finish({ result: value }, request('done'));
        at += 1000;
        current = await c.spawn({ name: 'peer-' + stage, profile: 'peer' }, request('peer-' + stage));
        await c.bind(current, knowledge, [{ topic: 'state', ops: knowledgeOps }], initial('rights-' + stage));
        await c.activate(current, stage, request('start-' + stage));
      }
    },
  });
  const handle = await host.start(program, null, { ...limits(1, 3), maxQueue: 1 }, request('scalemas-run'));
  const result = await inspect(handle);
  verifyKnowledgeReuse(calls);
  return { ...result, calls, value, searchSize };
}
