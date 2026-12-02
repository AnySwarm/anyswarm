import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

test('the candidate CLI opens a selector and handles continuous input in a real Linux terminal', {
  skip: process.platform !== 'linux', timeout: 45_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-pty-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));
  const wrapper = join(directory, 'anys');
  await writeFile(wrapper, '#!/bin/sh\nexec ' + "'" + process.execPath.replaceAll("'", "'\\''") + "' '" + cli.replaceAll("'", "'\\''") + "' \"$@\"\n");
  await chmod(wrapper, 0o700);
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-basic.py', import.meta.url)), wrapper, directory], {
    timeout: 40_000, maxBuffer: 1024 * 1024,
  });
  t.diagnostic(stdout.trim());
});
