import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextBoard } from '../../../examples/swarm-program/expressiveness/reference/agensh/board.js';

test('overlapping claims expire strictly after their TTL and remain in persisted history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agensh-board-'));
  const board = new ContextBoard(join(dir, 'board.db'), () => 0);
  try {
    assert.equal(board.publish('a', { type: 'CLAIM', content: 'normalize' }).status, 'admitted');
    assert.equal(board.publish('b', { type: 'CLAIM', content: 'normalize' }).status, 'admitted');
    assert.equal(board.read(3_600_000).length, 2);
    assert.equal(board.read(3_600_001).length, 0);
    assert.equal(board.history('normalize').length, 2);
  } finally {
    board.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('service normalization precedes admission and a cursor only belongs to one reader', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agensh-board-'));
  const board = new ContextBoard(join(dir, 'board.db'), () => 0);
  try {
    board.publish('a', { type: 'FACT', content: 'known fact' });
    board.publish('b', { type: 'FACT', content: 'known fact' });
    assert.match(board.snapshot('c'), /known fact \(x2\)/);
    assert.equal(board.snapshot('c'), '(no shared lessons yet)');
    assert.match(board.snapshot('d'), /known fact \(x2\)/);
    board.publish('a', { type: 'FACT', content: 'known fact' });
    assert.match(board.snapshot('c'), /known fact/);
    assert.equal(
      board.publish('a', { type: 'PATCH_SUMMARY', content: 'files=x | evidence=pending' }).status,
      'rejected',
    );
    const note = board.publish('a', {
      type: 'SUGGESTION',
      content: 'change=x | evidence=passed ' + 'x'.repeat(301),
    });
    assert.equal(note.status, 'admitted');
    assert.equal(board.history().at(-1)?.content.length, 300);
  } finally {
    board.close();
    await rm(dir, { recursive: true, force: true });
  }
});
