import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Board } from '../examples/services/persistent-board/business.js';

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
