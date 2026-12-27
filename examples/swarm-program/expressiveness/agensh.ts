import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { defineSwarm, type Agent, type Json, type Medium } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition, type ManagedWrite } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { bound, initial, inspect, invalid, limits, object, recordMedium, request,
  requireThat, text, type MediumCall } from './common.js';

export type Intent = { author: string; task: string };
export type Suggestion = { id: string; author: string; task: string; body: string };
export type AgenshMessage = { id: string; from: string; to: string; body: string };
export type PublicContext = {
  older?: string;
  claims: Intent[]; suggestions: Suggestion[]; accepted: { author: string; id: string }[];
  publications: { author: string; commit: string; summary: string }[];
  retirements: { author: string; checkpoint: string; reason: string }[];
};
const route = (effect: 'read' | 'write') => ({ topic: 'state', effect });

// A value and a reply each have their own byte limit. Link immutable entries
// so a busy team never rewrites the full history or shifts an older page.
const key = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Update = { [K in Exclude<keyof PublicContext, 'older'>]?: PublicContext[K][number] };

function append(tx: ManagedWrite, scope: string, id: string, value: Json) {
  const head = key('head', scope);
  tx.put(key('item', scope, id), { value, previous: tx.get(head) ?? null });
  tx.put(head, id);
}

function page<T extends Json>(tx: ManagedWrite, scope: string, before: Json | undefined) {
  const item = (id: string) => {
    const row = tx.get(key('item', scope, id));
    if (!row) return invalid('INVALID');
    return row as { value: T; previous: string | null };
  };
  let cursor = before === undefined ? tx.get(key('head', scope)) as string | undefined : item(text(before, 128)).previous;
  let bytes = 0, oldest: string | undefined;
  const items: T[] = [];
  while (cursor) {
    const row = item(cursor);
    const size = Buffer.byteLength(JSON.stringify(row.value)) + 1;
    if (bytes + size > 32768) {
      if (!oldest) return invalid('FULL');
      break;
    }
    items.push(row.value);
    bytes += size;
    oldest = cursor;
    cursor = row.previous;
  }
  return { items: items.reverse(), older: cursor ? oldest : undefined };
}

function inspectContext(tx: ManagedWrite, before: Json | undefined): PublicContext {
  const { items, older } = page<Update>(tx, 'public', before);
  const state: PublicContext = { claims: [], suggestions: [], accepted: [], publications: [], retirements: [] };
  if (older) state.older = older;
  for (const item of items) {
    if (item.claims) state.claims.push(item.claims);
    if (item.suggestions) state.suggestions.push(item.suggestions);
    if (item.accepted) state.accepted.push(item.accepted);
    if (item.publications) state.publications.push(item.publications);
    if (item.retirements) state.retirements.push(item.retirements);
  }
  // The Controller and newcomer need the handoff even after it rolls off the first page.
  if (before === undefined && !state.retirements.length) {
    const last = tx.get('last-retirement') as PublicContext['retirements'][number] | undefined;
    if (last) state.retirements.push(last);
  }
  return state;
}

export const agenshContext: ManagedDefinition = {
  manifest: Object.fromEntries([
    ...['claim', 'send', 'suggest', 'accept', 'publish', 'retire'].map(op => [op, route('write')]),
    ...['inspect', 'inbox'].map(op => [op, route('read')]),
  ]),
  run(tx, { subject, op, input, operationId }) {
    const data = object(input);
    if (op === 'inspect') return inspectContext(tx, data.before);
    if (op === 'inbox') return page<AgenshMessage>(tx, key('inbox', subject), data.before).items;
    if (tx.get(key('retired', subject))) return invalid('DENIED');
    if (op === 'send') {
      const message = { id: operationId, from: subject, to: text(data.to, 128), body: text(data.body) };
      if (message.to === subject || !tx.get(key('claimant', message.to))) return invalid('DENIED');
      append(tx, key('inbox', message.to), operationId, message);
      return message;
    }
    // Authorization and uniqueness apply to the full history, even outside the latest page.
    function publish<K extends keyof Update>(kind: K, value: PublicContext[K][number]) {
      append(tx, 'public', operationId, { [kind]: value });
      return value;
    }
    if (op === 'claim') {
      tx.put(key('claimant', subject), true);
      return publish('claims', { author: subject, task: text(data.task, 64) });
    } else if (op === 'suggest') {
      const id = text(data.id, 64);
      if (tx.get(key('suggestion', id))) return invalid('CONFLICT');
      tx.put(key('suggestion', id), subject);
      return publish('suggestions', { id, author: subject, task: text(data.task, 64), body: text(data.body) });
    } else if (op === 'accept') {
      const id = text(data.id, 64);
      const author = tx.get(key('suggestion', id));
      if (!author || author === subject || tx.get(key('accepted', id))) return invalid('CONFLICT');
      tx.put(key('accepted', id), true);
      return publish('accepted', { id, author: subject });
    } else if (op === 'publish') {
      const commit = text(data.commit, 64);
      tx.put(key('publication', subject, commit), true);
      return publish('publications', { author: subject, commit, summary: text(data.summary) });
    } else {
      const retirement = { author: subject, checkpoint: text(data.checkpoint, 64), reason: text(data.reason) };
      if (!tx.get(key('publication', subject, retirement.checkpoint))) return invalid('CONFLICT');
      tx.put(key('retired', subject), true);
      tx.put('last-retirement', retirement);
      return publish('retirements', retirement);
    }
  },
};
export const agenshOps = ['claim', 'send', 'suggest', 'accept', 'publish', 'retire', 'inspect', 'inbox'] as const;

export function verifyAgensh(calls: readonly MediumCall[]) {
  const claims = calls.filter(c => c.op === 'claim' && object(c.input).task === 'normalize');
  requireThat(claims.length === 2 && claims[0].subject !== claims[1].subject, 'Overlapping declarations were lost');
  const recipient = claims[1].subject;
  const inbox = calls.findIndex(c => c.op === 'inbox' && c.subject === recipient &&
    (c.value as AgenshMessage[]).some(m => m.from === claims[0].subject && m.body.includes('tokenize')));
  requireThat(inbox >= 0 && calls.some((c, i) => i > inbox && c.op === 'claim' && c.subject === recipient &&
    object(c.input).task === 'tokenize'), 'Missing private negotiation');
  const suggestion = calls.find(c => c.op === 'suggest');
  const accepted = calls.find(c => c.op === 'accept');
  requireThat(suggestion && accepted && suggestion.subject !== accepted.subject &&
    object(suggestion.input).id === object(accepted.input).id, 'Missing suggestion adoption');
  const retired = calls.find(c => c.op === 'retire');
  requireThat(retired && calls.some(c => c.op === 'publish' && c.subject !== retired.subject &&
    object(c.input).summary === 'Count the integrated normalized tokens'), 'Missing successor delivery');
}

/** Real Git commits enforce expected-head writes. The context Medium retains intent and messages. */
export async function runAgensh() {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-agensh-'));
  const exec = promisify(execFile);
  const git = async (...args: string[]) => (await exec('git', args, { cwd: directory,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    timeout: 5000, maxBuffer: 64 * 1024 })).stdout.trim();
  try {
    await git('init', '--initial-branch=main');
    await git('config', 'user.name', 'Agensh fixture');
    await git('config', 'user.email', 'agensh@example.invalid');
    await writeFile(join(directory, 'README.md'), 'Integrate normalize, tokenize, then count.\n');
    await git('add', '.'); await git('commit', '-m', 'Create shared workspace');
    const initialHead = await git('rev-parse', 'HEAD');
    let lock = Promise.resolve();
    const integrate = async (author: string, expected: string, name: string, source: string) => {
      const before = lock;
      const released = Promise.withResolvers<void>();
      lock = released.promise;
      await before;
      try {
        if (await git('rev-parse', 'HEAD') !== expected) return invalid('CONFLICT');
        await writeFile(join(directory, name + '.mjs'), source);
        await git('add', '.');
        await git('-c', 'user.name=' + author, '-c', 'user.email=member@example.invalid', 'commit', '-m', 'Integrate ' + name);
        return git('rev-parse', 'HEAD');
      } finally { released.resolve(); }
    };
    const calls: MediumCall[] = [];
    const members: Agent[] = [];
    let context: Medium;
    let value = 0;
    let newInbox = -1;
    let staleRejected = false;
    const both = Promise.withResolvers<void>();
    const instructed = Promise.withResolvers<void>();
    const tokenized = Promise.withResolvers<void>();
    const successorDone = Promise.withResolvers<void>();
    let claims = 0;
    const executor = scriptExecutor(async port => {
      const medium = await bound(port, 'context');
      const call = (op: string, input: Json, key = op) => port.invoke(medium, op, input, request(key));
      if (port.cause.kind !== 'change' && port.cause.value === 'successor') {
        newInbox = ((await call('inbox', {})).value as AgenshMessage[]).length;
        const state = (await call('inspect', {})).value as PublicContext;
        requireThat(state.retirements.length === 1 && state.publications.length >= 2, 'Missing public checkpoint');
        const head = await git('rev-parse', 'HEAD');
        const norm = await import(pathToFileURL(join(directory, 'normalize.mjs')).href);
        const split = await import(pathToFileURL(join(directory, 'tokenize.mjs')).href);
        value = split.tokenize(norm.normalize(' Hello WORLD ')).length;
        const commit = await integrate(port.self.id, head, 'count',
          "import {normalize} from './normalize.mjs';\nimport {tokenize} from './tokenize.mjs';\nexport const count=s=>tokenize(normalize(s)).length;\n");
        await call('publish', { commit, summary: 'Count the integrated normalized tokens' });
        successorDone.resolve();
        return;
      }
      await call('claim', { task: 'normalize' });
      if (++claims === 2) both.resolve();
      await both.promise;
      const state = (await call('inspect', {})).value as PublicContext;
      const first = state.claims[0].author;
      const second = state.claims[1].author;
      if (port.self.id === first) {
        await call('send', { to: second, body: 'Please switch to tokenize while I normalize' });
        instructed.resolve();
        await tokenized.promise;
        const inbox = (await call('inbox', {})).value as AgenshMessage[];
        requireThat(inbox.some(m => m.body.includes('lower')), 'Missing peer suggestion');
        await call('accept', { id: 'lower' });
        try { await integrate(port.self.id, initialHead, 'normalize', ''); }
        catch (error) {
          requireThat((error as { code?: string }).code === 'CONFLICT', 'Unexpected write failure');
          staleRejected = true;
        }
        requireThat(staleRejected, 'Old version write was accepted');
        const latest = await git('rev-parse', 'HEAD');
        const source = "export const normalize=s=>s.trim().toLowerCase();\n";
        const commit = await integrate(port.self.id, latest, 'normalize', source);
        const norm = await import(pathToFileURL(join(directory, 'normalize.mjs')).href);
        requireThat(norm.normalize(' HELLO ') === 'hello', 'Suggestion failed validation');
        await call('publish', { commit, summary: 'Normalize by trimming and lowering' });
        await call('retire', { checkpoint: commit, reason: 'Integrated my work and documented the checkpoint' });
        return;
      }
      await instructed.promise;
      const inbox = (await call('inbox', {})).value as AgenshMessage[];
      requireThat(inbox.some(m => m.body.includes('tokenize')), 'Missing negotiation');
      await call('claim', { task: 'tokenize' }, 'reselect');
      await call('suggest', { id: 'lower', task: 'normalize', body: 'Convert to lower case before tokenizing' });
      const commit = await integrate(port.self.id, initialHead, 'tokenize', "export const tokenize=s=>s?s.split(/\\s+/):[];\n");
      await call('publish', { commit, summary: 'Tokenize on whitespace' });
      await call('send', { to: first, body: 'Tokenize is integrated. Please adopt lower.' }, 'response');
      tokenized.resolve();
      await successorDone.promise; // The other original member stays active during replacement.
    });
    const host = createHost({ managed: { context: recordMedium(agenshContext, calls) },
      profiles: { member: { provider: localProvider(), executor } } });
    const program = defineSwarm<null>({
      name: 'agensh',
      async setup(s) {
        context = await s.mount('context', { adapter: 'context', ownership: 'owned', config: {} }, request('context'));
        for (let i = 0; i < 2; i++) {
          const a = await s.spawn({ name: 'member-' + i, profile: 'member' }, request('member-' + i));
          members.push(a);
          await s.bind(a, context, [{ topic: 'state', ops: agenshOps }], initial('rights-' + i));
          await s.activate(a, 'Choose work', request('start-' + i));
        }
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        let replaced = false;
        let settled = 0;
        for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (fact.kind === 'activation.failed') throw Error('Agensh member failed');
          if (fact.kind !== 'activation.settled') continue;
          settled++;
          if (!replaced) {
            const state = (await c.invoke(context, 'inspect', {}, request('retirement-check'))).value as PublicContext;
            const retirement = state.retirements.find(r => r.author === fact.actorId);
            requireThat(retirement, 'Only a self-declared retirement can trigger replacement');
            const previous = members.find(a => a.id === retirement.author)!;
            const receipt = await c.stop(previous, request('retire'));
            requireThat(receipt.execution === 'stopped' && receipt.status === 'confirmed', 'Old member still executing');
            const successor = await c.spawn({ name: 'successor', profile: 'member' }, request('successor'));
            members.push(successor);
            await c.bind(successor, context, [{ topic: 'state', ops: agenshOps }], initial('successor-rights'));
            await c.activate(successor, 'successor', request('successor-start'));
            replaced = true;
          }
          if (settled === 3) return c.finish({ words: value }, request('done'));
        }
      },
    });
    const handle = await host.start(program, null, { ...limits(2, 3), maxConcurrent: 2 }, request('agensh-run'));
    const result = await inspect(handle);
    verifyAgensh(calls);
    requireThat(value === 2, 'Incorrect integrated word count');
    return { ...result, calls, members, value, newInbox, staleRejected };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
