import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const execute = promisify(execFile);
test('next packaging changes all staged package identities while leaving checkout versions untouched', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-preview-pack-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'scripts'));
  const packScript = await readFile(new URL('../../scripts/pack-release.ts', import.meta.url), 'utf8');
  await writeFile(join(directory, 'scripts/pack-release.ts'), packScript);
  const manifest = JSON.stringify({ name: '@anyswarm/core', version: '0.5.1', private: true, type: 'module',
    files: ['marker.txt', 'npm-shrinkwrap.json', 'package.development.json', 'npm-shrinkwrap.development.json'] });
  const lock = JSON.stringify({ name: '@anyswarm/core', version: '0.5.1', lockfileVersion: 3,
    packages: { '': { name: '@anyswarm/core', version: '0.5.1' } } });
  await Promise.all([writeFile(join(directory, 'package.json'), manifest), writeFile(join(directory, 'npm-shrinkwrap.json'), lock),
    writeFile(join(directory, 'marker.txt'), 'candidate content')]);
  const version = '0.6.0-next.123.g091ec69e3342';
  const args = [join(directory, 'scripts/pack-release.ts'), join(directory, 'artifacts'), '--skip-build', '--version', version];
  const { stdout } = await execute(process.execPath, args, { cwd: directory });
  const archive = stdout.trim();
  for (const file of ['package.json', 'package.development.json', 'npm-shrinkwrap.json', 'npm-shrinkwrap.development.json']) {
    const json = JSON.parse((await execute('tar', ['-xOf', archive, `package/${file}`])).stdout);
    assert.equal(json.version, version, file);
    if (json.packages) assert.equal(json.packages[''].version, version, file);
  }
  const first = await readFile(archive);
  await execute(process.execPath, args, { cwd: directory });
  assert.deepEqual(await readFile(archive), first);
  assert.equal(await readFile(join(directory, 'package.json'), 'utf8'), manifest);
  assert.equal(await readFile(join(directory, 'npm-shrinkwrap.json'), 'utf8'), lock);
  for (const invalid of ['0.6.0', '0.6.0-next.01.g091ec69e3342', '0.6.0-next.1.000000000000']) {
    await assert.rejects(execute(process.execPath, [...args.slice(0, -1), invalid], { cwd: directory }), /staged version override/);
  }
});
