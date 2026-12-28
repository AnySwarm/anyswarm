import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SharedMain,
  git,
} from '../../../examples/swarm-program/expressiveness/reference/legion/repository.js';

test('sync refuses tracked edits before fetching and preserves HEAD index and files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'legion-sync-'));
  try {
    const repo = await SharedMain.create(root, ['red', 'blue']);
    const a = repo.directory('red'),
      b = repo.directory('blue');
    await writeFile(join(a, 'edit.txt'), 'base\n');
    await repo.tool('red', 'commit', { files: ['edit.txt'], message: 'base' });
    await repo.tool('red', 'publish');
    await repo.tool('blue', 'sync');
    await writeFile(join(b, 'edit.txt'), 'private edit\n');
    const snapshot = async () => ({
      head: await git(b, 'rev-parse', 'HEAD'),
      index: await git(b, 'write-tree'),
      files: await readFile(join(b, 'edit.txt'), 'utf8'),
      remote: await git(b, 'rev-parse', 'team/main'),
    });
    for (const update of [false, true]) {
      if (update) {
        await writeFile(join(a, 'other.txt'), 'new remote\n');
        await repo.tool('red', 'commit', { files: ['other.txt'], message: 'remote' });
        await repo.tool('red', 'publish');
      }
      const before = await snapshot();
      const result = await repo.tool('blue', 'sync');
      assert.equal(result.ok, false);
      assert.equal(result.stage, 'uncommitted');
      assert.deepEqual(await snapshot(), before);
    }
    await repo.tool('blue', 'commit', { files: ['edit.txt'], message: 'private now committed' });
    assert.equal((await repo.tool('blue', 'sync')).ok, true);
    assert.equal(await readFile(join(b, 'other.txt'), 'utf8'), 'new remote\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
