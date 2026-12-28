import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompilerRepository } from '../../../examples/swarm-program/expressiveness/reference/compiler/repository.js';

test('Git Compiler preserves descriptive paths and private checkout contents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'compiler-policy-'));
  try {
    const repo = await CompilerRepository.create(root, ['a', 'b', 'c']);
    await repo.write('a', 'secret.txt', 'private');
    assert.equal(await repo.read('b', 'secret.txt'), undefined);
    assert.equal((await repo.claim('a', 'fix_Wren.txt', 'Investigate a Wren failure.\n')).exit, 0);
    await repo.sync('b');
    assert.equal(await repo.read('b', 'current_tasks/fix_Wren.txt'), 'Investigate a Wren failure.\n');
    assert.equal((await repo.claim('b', 'wren-cleanup.txt', 'Same semantic task, distinct path.\n')).exit, 0);
    assert.deepEqual(await repo.locks(), ['fix_Wren.txt', 'wren-cleanup.txt']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Git Compiler contenders reach receive-pack and exactly one acquires a shared path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'compiler-race-'));
  try {
    const repo = await CompilerRepository.create(root, ['a', 'b', 'c']);
    for (const actor of ['a', 'b', 'c']) {
      await repo.write(actor, 'current_tasks/task.txt', actor + '\n');
      await repo.commit(actor, 'Claim the same path');
    }
    const barrier = await repo.receiveBarrier(3);
    try {
      const results = await Promise.all(['a', 'b', 'c'].map((actor) => repo.push(actor)));
      assert.equal((await barrier.arrivals()).length, 3);
      assert.equal(results.filter((result) => result.exit === 0).length, 1);
      assert.equal(
        results.filter((result) => result.exit !== 0 && /remote rejected|cannot lock ref/.test(result.stderr))
          .length,
        2,
      );
      assert.deepEqual(await repo.locks(), ['task.txt']);
    } finally {
      await barrier.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
