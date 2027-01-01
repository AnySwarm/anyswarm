import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { execute, preparePackageArchive } from './fixtures/package-archive.js';

test('the documented archive install leaves the enclosing npm workspace intact', async t => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(root);
  const unpacked = join(root, 'unpacked');
  await mkdir(unpacked);
  await execute('tar', ['-xzf', archive, '-C', unpacked]);
  const packageRoot = join(unpacked, 'package');
  for (const entry of ['README.md', 'CHANGELOG.md']) {
    const source = await readFile(join(packageRoot, entry), 'utf8');
    for (const link of source.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      const target = link[1];
      if (/^(?:[a-z]+:|\/|#)/i.test(target)) continue;
      const path = resolve(packageRoot, dirname(entry), target);
      assert.ok(path.startsWith(`${packageRoot}/`), `${entry} link escapes package: ${target}`);
      await readFile(path);
    }
  }
  for (const entry of ['README.md', 'docs/en/latest.md', 'docs/zh/latest.md']) {
    assert.ok((await readFile(join(packageRoot, entry), 'utf8')).trim(), `${entry} is readable in archive`);
  }
  const migrationDir = join(root, 'migration');
  const runDir = join(migrationDir, 'run');
  await mkdir(runDir, { recursive: true });
  const installedExample = join(packageRoot, 'dist/examples/swarm-program/autoresearch-migration/index.js');
  const verifier = join(packageRoot, 'examples/swarm-program/autoresearch-migration/offline-verify.mjs');
  await execute(process.execPath, [installedExample, runDir]);
  await execute(process.execPath, [verifier, join(runDir, 'evidence.json'), join(runDir, 'record.json')]);
  const cwd = join(root, 'existing project');
  // Even TMPDIR falls inside the workspace glob. Only its fresh subdirectories may change.
  const scratch = join(cwd, 'packages');
  await mkdir(scratch, { recursive: true });
  await mkdir(join(cwd, 'node_modules'));
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'existing', private: true, workspaces: ['packages/*'] }));
  await writeFile(join(cwd, 'package-lock.json'), '{"name":"existing","lockfileVersion":3,"packages":{}}');
  await writeFile(join(cwd, 'node_modules', 'keep'), 'existing dependency');
  await writeFile(join(cwd, 'program.mts'), 'user file');

  async function snapshot() {
    const files = ['package.json', 'package-lock.json', 'node_modules/keep', 'program.mts'];
    return {
      entries: (await readdir(cwd)).sort(),
      dependencies: (await readdir(join(cwd, 'node_modules'))).sort(),
      contents: await Promise.all(files.map(f => readFile(join(cwd, f)))),
    };
  }
  const before = await snapshot();
  const env = { HOME: root, PATH: process.env.PATH, TMPDIR: scratch };
  for (const file of ['README.md', 'docs/en/latest.md', 'docs/zh/latest.md']) {
    const text = await readFile(file, 'utf8');
    const snippet = text.match(/```sh\n(archive=[\s\S]*?)\n```/);
    assert.ok(snippet, file);
    const script = snippet[1].replace(/\/absolute\/path\/to\/[^'\n]+\.tgz/, () => archive);
    const { stdout } = await execute('sh', ['-c', script], { cwd, env });
    const [run, inspected, verified] = stdout.trim().split('\n').slice(-3).map(line => JSON.parse(line));
    assert.equal(inspected.runId, run.run.id);
    assert.equal(inspected.outcome, 'completed');
    assert.equal(inspected.execution, 'stopped');
    assert.equal(inspected.usage.activations, 3);
    assert.equal(inspected.resources, 'released');
    assert.equal(verified.verdict, 'consistent');
    assert.deepEqual(await snapshot(), before);
    for (const failure of ['mktemp() { return 1; }', 'cd() { return 1; }']) {
      const probe = [failure, 'npm() { exit 99; }', script].join('\n');
      await assert.rejects(execute('sh', ['-c', probe], { cwd, env }), { code: 1 });
      assert.deepEqual(await snapshot(), before);
    }
  }
});
