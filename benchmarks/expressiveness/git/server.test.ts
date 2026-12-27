import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { teamRepository, type GitEvent } from './server.ts';

const exec = promisify(execFile);
const actors = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
async function fixture(t: { after(fn: () => unknown): unknown }, mode: 'locks' | 'shared' = 'locks') {
  const root = mkdtempSync(join(tmpdir(), 'expressive-git-'));
  const events: GitEvent[] = [];
  const server = await teamRepository({ directory: join(root, 'service'), listen: '127.0.0.1', seed: { 'TEAM.md': 'rules\n', 'base.txt': 'seed\n' }, protectedPaths: ['TEAM.md'], mode, observe: event => events.push(event) });
  t.after(async () => { await server.close(); rmSync(root, { recursive: true, force: true }); });
  const clients = [];
  for (let i = 0; i < actors.length; i++) {
    const password = server.authorize(actors[i]);
    const path = join(root, 'clone-' + i);
    const header = 'Authorization: Basic ' + Buffer.from(actors[i] + ':' + password).toString('base64');
    const git = async (...args: string[]) => {
      try { return (await exec('git', ['-c', 'http.extraHeader=' + header, '-C', path, ...args], { encoding: 'utf8' })).stdout.trim(); }
      catch (error) { throw Error(String((error as { stderr?: string }).stderr ?? 'Git failed').replaceAll(password, '[redacted]').replaceAll(header, '[redacted]')); }
    };
    await exec('git', ['-c', 'http.extraHeader=' + header, 'clone', '-q', server.url, path]);
    await git('config', 'user.name', 'Client'); await git('config', 'user.email', 'client@example.invalid');
    clients.push({ path, git, header });
  }
  return { root, server, clients, events };
}

async function commit(client: { git(...args: string[]): Promise<string> }, message = 'work') { await client.git('add', '.'); await client.git('commit', '-qm', message); return await client.git('rev-parse', 'HEAD'); }

test('real Git allows one lock owner, rejects a competing push, and records authenticated delivery', async t => {
  const f = await fixture(t);
  const [a, b] = f.clients;
  for (const [i, c] of f.clients.entries()) { mkdirSync(join(c.path, 'current_tasks')); writeFileSync(join(c.path, 'current_tasks/parser'), actors[i] + '\n'); await commit(c, 'claim'); }
  await a.git('push', 'origin', 'main');
  await assert.rejects(b.git('push', 'origin', 'main'));
  await b.git('reset', '--hard', 'origin/main'); await b.git('fetch', 'origin'); await b.git('reset', '--hard', 'origin/main');
  writeFileSync(join(b.path, 'current_tasks/parser'), actors[1] + '\n'); await commit(b);
  await assert.rejects(b.git('push', 'origin', 'main'));
  writeFileSync(join(a.path, 'parser.txt'), 'delivered'); rmSync(join(a.path, 'current_tasks/parser')); const delivered = await commit(a, 'publish');
  await a.git('push', 'origin', 'main');
  assert.equal(await f.server.head(), delivered);
  assert.ok(f.events.some(e => e.kind === 'push' && e.agent === actors[0] && e.accepted && e.acquired?.includes('parser')));
  assert.ok(f.events.some(e => e.kind === 'push' && e.agent === actors[1] && !e.accepted));
  assert.ok(f.events.some(e => e.kind === 'push' && e.agent === actors[0] && e.accepted && e.released?.includes('parser')));
  const exported = join(f.root, 'export'); await f.server.exportTree(exported);
  assert.equal(readFileSync(join(exported, 'parser.txt'), 'utf8'), 'delivered');
});

test('Git protects task instructions and rejects links, alternate branches and rewritten history', async t => {
  const f = await fixture(t, 'shared'); const [a] = f.clients;
  writeFileSync(join(a.path, 'TEAM.md'), 'changed'); await commit(a);
  await assert.rejects(a.git('push', 'origin', 'main'));
  await a.git('reset', '--hard', f.server.initial);
  symlinkSync('/etc/passwd', join(a.path, 'link')); await commit(a);
  await assert.rejects(a.git('push', 'origin', 'main'));
  await a.git('reset', '--hard', f.server.initial);
  writeFileSync(join(a.path, 'work'), 'valid'); const first = await commit(a); await a.git('push', 'origin', 'main');
  await assert.rejects(a.git('push', 'origin', 'HEAD:other'));
  await a.git('reset', '--hard', f.server.initial); writeFileSync(join(a.path, 'different'), 'rewritten'); await commit(a);
  await assert.rejects(a.git('push', '--force', 'origin', 'main'));
  assert.equal(await f.server.head(), first);
  assert.ok(f.events.some(e => e.kind === 'push' && !e.accepted && e.reason === 'PROTECTED_PATH'));
  assert.ok(f.events.some(e => e.kind === 'push' && !e.accepted && e.reason === 'INVALID_TREE'));
});

test('revocation fences stale credentials and only the revoked lock can be recovered', async t => {
  const f = await fixture(t); const [a, b] = f.clients;
  mkdirSync(join(a.path, 'current_tasks')); writeFileSync(join(a.path, 'current_tasks/recover'), actors[0] + '\n');
  await commit(a); await a.git('push', 'origin', 'main');
  await assert.rejects(f.server.recoverLock('recover', actors[0]));
  f.server.revoke(actors[0]);
  await assert.rejects(a.git('ls-remote', 'origin'));
  const rejected = await fetch(f.server.url + '/git-receive-pack', { method: 'POST', headers: { authorization: a.header.slice('Authorization: '.length), 'content-type': 'application/x-git-receive-pack-request' }, body: '0000' });
  assert.equal(rejected.status, 401);
  await assert.rejects(f.server.recoverLock('recover', actors[1]));
  await f.server.recoverLock('recover', actors[0]);
  await b.git('fetch', 'origin'); await b.git('reset', '--hard', 'origin/main');
  mkdirSync(join(b.path, 'current_tasks')); writeFileSync(join(b.path, 'current_tasks/recover'), actors[1] + '\n');
  await commit(b); await b.git('push', 'origin', 'main');
  assert.ok(f.events.some(e => e.kind === 'denied' && e.agent === actors[0]));
  assert.ok(f.events.some(e => e.kind === 'recover' && e.agent === actors[0] && e.accepted));
  assert.ok(f.events.some(e => e.kind === 'push' && e.agent === actors[1] && e.accepted && e.acquired?.includes('recover')));
});

test('shared mode retains independent overlapping claims without imposing task locks', async t => {
  const f = await fixture(t, 'shared'); const [a, b] = f.clients;
  mkdirSync(join(a.path, 'claims')); writeFileSync(join(a.path, 'claims/first.json'), JSON.stringify({ task: 'normalize', actor: actors[0] }));
  await commit(a); await a.git('push', 'origin', 'main');
  await b.git('pull', '--rebase', 'origin', 'main');
  writeFileSync(join(b.path, 'claims/second.json'), JSON.stringify({ task: 'normalize', actor: actors[1] }));
  await commit(b); await b.git('push', 'origin', 'main');
  const target = join(f.root, 'shared'); await f.server.exportTree(target);
  assert.equal(JSON.parse(readFileSync(join(target, 'claims/first.json'), 'utf8')).task, 'normalize');
  assert.equal(JSON.parse(readFileSync(join(target, 'claims/second.json'), 'utf8')).task, 'normalize');
});

test('attempt logs stay supplemental and sealing freezes delivery while preserving reads', async t => {
  const f = await fixture(t, 'shared'); const [a] = f.clients;
  const response = await fetch(f.server.url.replace('/team.git', '/attempt'), { method: 'POST', headers: { authorization: a.header.slice('Authorization: '.length), 'content-type': 'application/json' }, body: JSON.stringify({ task: 'workspace', phase: 'rejected', base: f.server.initial }) });
  assert.equal(response.status, 204);
  assert.ok(f.events.some(e => e.kind === 'attempt' && e.phase === 'rejected' && !e.accepted));
  f.server.seal();
  writeFileSync(join(a.path, 'late'), 'ignored'); await commit(a);
  await assert.rejects(a.git('push', 'origin', 'main'));
  assert.ok((await a.git('ls-remote', 'origin')).includes(f.server.initial));
  assert.equal(await f.server.head(), f.server.initial);
  assert.throws(() => f.server.authorize('another'));
});
