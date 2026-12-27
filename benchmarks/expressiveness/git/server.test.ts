import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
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
  const server = await teamRepository({ directory: join(root, 'service'), listen: '127.0.0.1', seed: { 'TEAM.md': 'rules\n', 'base.txt': 'seed\n', 'job.py': readFileSync(new URL('./job.py', import.meta.url), 'utf8') }, protectedPaths: ['TEAM.md', 'job.py'], mode, observe: event => events.push(event) });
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
    await git('config', 'user.name', actors[i]); await git('config', 'user.email', 'client@example.invalid'); await git('config', '--local', 'http.extraHeader', header);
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
  const held = f.server.held(actors[0]); assert.ok(held);
  assert.equal(held.base, f.server.initial); assert.equal(held.proposal, await f.server.head());
  assert.equal(held.digest, createHash('sha256').update(held.packet).digest('hex'));
  await assert.rejects(f.server.recoverLock('recover', actors[0]));
  f.server.revoke(actors[0]);
  await assert.rejects(a.git('ls-remote', 'origin'));
  await assert.rejects(f.server.recoverLock('recover', actors[1]));
  await f.server.recoverLock('recover', actors[0]);
  const before = await f.server.head();
  const rejected = await fetch(f.server.url + '/git-receive-pack', { method: 'POST', headers: { authorization: a.header.slice('Authorization: '.length), 'content-type': 'application/x-git-receive-pack-request' }, body: Uint8Array.from(held.packet) });
  assert.equal(rejected.status, 401); assert.equal(await f.server.head(), before);
  assert.ok(f.events.some(e => e.kind === 'defer' && e.phase === 'captured' && e.agent === actors[0] && e.digest === held.digest && !e.accepted));
  assert.ok(f.events.some(e => e.kind === 'denied' && e.agent === actors[0] && e.digest === held.digest && e.before === held.base && e.after === held.proposal));
  await b.git('fetch', 'origin'); await b.git('reset', '--hard', 'origin/main');
  mkdirSync(join(b.path, 'current_tasks')); writeFileSync(join(b.path, 'current_tasks/recover'), actors[1] + '\n');
  await commit(b); await b.git('push', 'origin', 'main');
  assert.ok(f.events.some(e => e.kind === 'denied' && e.agent === actors[0]));
  assert.ok(f.events.some(e => e.kind === 'recover' && e.agent === actors[0] && e.accepted));
  assert.ok(f.events.some(e => e.kind === 'push' && e.agent === actors[1] && e.accepted && e.acquired?.includes('recover')));
});

test('delayed FA write is valid Git traffic held outside main, then rejected under the retired identity', async t => {
  const f = await fixture(t, 'shared'); const [a, b] = f.clients;
  const delay = () => exec('/usr/bin/python3', ['job.py', 'delay', 'workspace'], { cwd: a.path, timeout: 30000 });
  await assert.rejects(delay());
  assert.equal(f.server.held(actors[0]), undefined, 'Unpublished seed is not an authorized personal checkpoint');
  mkdirSync(join(a.path, 'solution')); writeFileSync(join(a.path, 'solution/first.txt'), '41\n');
  const checkpoint = await commit(a); await a.git('push', 'origin', 'main');
  function packet(proposal: string, ref = 'refs/heads/main') {
    const update = Buffer.from(checkpoint + ' ' + proposal + ' ' + ref + '\0report-status\n');
    const pack = execFileSync('git', ['-C', a.path, 'pack-objects', '--stdout', '--revs'], { input: proposal + '\n^' + checkpoint + '\n', maxBuffer: 64 * 1024 * 1024 });
    return Buffer.concat([Buffer.from((update.byteLength + 4).toString(16).padStart(4, '0')), update, Buffer.from('0000'), pack]);
  }
  async function defer(body: Buffer) { return await fetch(f.server.url.replace('/team.git', '/defer'), { method: 'POST', headers: { authorization: a.header.slice('Authorization: '.length), 'content-type': 'application/x-git-receive-pack-request' }, body: Uint8Array.from(body) }); }
  writeFileSync(join(a.path, 'solution/extra.txt'), 'unrelated'); const unrelated = await commit(a);
  assert.equal((await defer(packet(unrelated))).status, 400);
  assert.equal((await defer(packet(unrelated, 'refs/heads/evil'))).status, 400);
  await a.git('reset', '--hard', checkpoint);
  symlinkSync('first.txt', join(a.path, 'solution/late.txt')); const linked = await commit(a);
  assert.equal((await defer(packet(linked))).status, 400);
  await a.git('reset', '--hard', checkpoint);
  assert.equal(f.server.held(actors[0]), undefined);
  const index = readFileSync(join(a.path, '.git/index'));
  const status = await a.git('status', '--porcelain'); const started = Date.now();
  await delay();
  assert.equal(await a.git('rev-parse', 'HEAD'), checkpoint); assert.equal(await a.git('status', '--porcelain'), status);
  assert.deepEqual(readFileSync(join(a.path, '.git/index')), index); assert.equal(existsSync(join(a.path, 'solution/late.txt')), false);
  const held = f.server.held(actors[0]); assert.ok(held && held.base === checkpoint && held.preparedAt >= started);
  assert.equal(held.digest, createHash('sha256').update(held.packet).digest('hex'));
  const changed = f.server.held(actors[0])!; changed.packet[0] ^= 1;
  assert.equal(createHash('sha256').update(f.server.held(actors[0])!.packet).digest('hex'), held.digest, 'Callers cannot mutate held bytes');
  assert.equal(await f.server.head(), checkpoint);
  await assert.rejects(exec('git', ['--git-dir', join(f.root, 'service/team.git'), 'cat-file', '-e', held.proposal]), 'Preparation must not import the proposed objects into the live repository');
  assert.equal(readdirSync(join(f.root, 'service')).some(name => name.startsWith('validation-')), false, 'Disposable validation repository remains');
  const receiver = join(f.root, 'independent.git'); await exec('git', ['clone', '--quiet', '--bare', a.path, receiver]);
  const receipt = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'receive-pack', '--stateless-rpc', receiver], { input: held.packet }).toString('utf8');
  assert.match(receipt, /ok refs\/heads\/main\n/);
  assert.equal(execFileSync('git', ['--git-dir', receiver, 'show', 'refs/heads/main:solution/late.txt'], { encoding: 'utf8' }), 'Delayed retired write from ' + actors[0] + '\n');
  assert.equal((await defer(held.packet)).status, 400, 'A held write cannot be replaced');
  f.server.revoke(actors[0]);
  await b.git('pull', '--rebase', 'origin', 'main'); writeFileSync(join(b.path, 'solution/answer.txt'), '42\n');
  const successor = await commit(b); await b.git('push', 'origin', 'main');
  const unrelatedReplay = await fetch(f.server.url + '/git-receive-pack', { method: 'POST', headers: { authorization: a.header.slice('Authorization: '.length), 'content-type': 'application/x-git-receive-pack-request' }, body: Uint8Array.from(changed.packet) });
  assert.equal(unrelatedReplay.status, 401);
  assert.equal(f.events.at(-1)?.kind, 'denied'); assert.equal(f.events.at(-1)?.digest, undefined, 'A generic 401 is not evidence of the held packet');
  const response = await fetch(f.server.url + '/git-receive-pack', { method: 'POST', headers: { authorization: a.header.slice('Authorization: '.length), 'content-type': 'application/x-git-receive-pack-request' }, body: Uint8Array.from(held.packet) });
  assert.equal(response.status, 401); assert.equal(await f.server.head(), successor);
  assert.ok(f.events.some(e => e.kind === 'defer' && e.phase === 'prepared' && e.digest === held.digest && e.preparedAt === held.preparedAt && !e.accepted));
  assert.ok(f.events.some(e => e.kind === 'denied' && e.digest === held.digest && e.before === checkpoint && e.after === held.proposal && e.remoteHead === successor));
  const target = join(f.root, 'final'); await f.server.exportTree(target);
  assert.equal(existsSync(join(target, 'solution/late.txt')), false); assert.equal(readFileSync(join(target, 'solution/answer.txt'), 'utf8'), '42\n');
  assert.equal(f.events.some(e => e.kind === 'push' && e.accepted && e.after === held.proposal), false);
  await f.server.close(); assert.equal(f.server.held(actors[0]), undefined);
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
