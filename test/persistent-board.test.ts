import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Board } from '../examples/services/persistent-board/business.js';
import { httpBoardService } from '../examples/services/persistent-board/index.js';
import { buildServiceRegistration, invokeServiceReply } from '../src/core/services.js';

test('Board commits survive an abrupt process kill without close or observation export', async t => {
  const root = await mkdtemp(join(tmpdir(), 'durable-board-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const path = join(root, 'board.sqlite');
  const child = fork(new URL('./fixtures/board-process.js', import.meta.url), [path], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  const committed = await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Board process exited before commit (${code})`)));
  });
  assert.deepEqual(committed, { id: 1, authorId: 'first-agent', text: 'confirmed finding' });
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
  const board = new Board(path);
  t.after(() => board.close());
  assert.deepEqual(board.list().map(({ id, authorId, text }) => ({ id, authorId, text })), [committed]);
  board.publish('replacement-agent', 'finding after replacement');
  assert.equal(board.list().length, 2);
});

test('the ordinary Python REST Board binds the same interface and preserves Host caller identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'python-board-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const child = spawn('python3', [new URL('../../examples/services/persistent-board/python/server.py', import.meta.url).pathname,
    '--database', join(root, 'board.sqlite')], { env: { ...process.env, BOARD_TOKEN: 'host-only-test-token' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
  });
  const lines = createInterface({ input: child.stdout });
  const url = await new Promise<string>((resolve, reject) => {
    lines.once('line', line => resolve(JSON.parse(line).url));
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Python Board exited (${code})`)));
  });
  const registration = buildServiceRegistration('board', httpBoardService({ url, token: 'host-only-test-token' }));
  const caller = { runtimeId: 'run', agentId: 'trusted-agent', profile: 'researcher' };
  const reply = await invokeServiceReply(registration, { operation: 'publish', input: { text: 'HTTP finding' }, caller,
    envelope: { operation_id: 'publish-http' }, signal: new AbortController().signal, assertAuthorized() {} });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.result.authorId, 'trusted-agent');
  const listed = await invokeServiceReply(registration, { operation: 'list', input: {}, caller,
    envelope: { operation_id: 'list-http' }, signal: new AbortController().signal, assertAuthorized() {} });
  assert.equal(listed.ok, true);
  assert.equal(listed.result[0].text, 'HTTP finding');
  const unauthorized = await fetch(url + '/entries');
  assert.equal(unauthorized.status, 401);
});
