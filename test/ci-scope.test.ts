import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../.github/ci-scope.sh', import.meta.url));

function createRepo(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'anyswarm-ci-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const put = (path: string, contents = 'test\n') => {
    const destination = join(cwd, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  };
  const commit = () => {
    git('add', '--all');
    git('-c', 'user.name=CI test', '-c', 'user.email=ci@example.test', 'commit', '-qm', 'Test changes');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  put('README.md');
  put('src/core/logo.svg');
  const base = commit();
  const scope = (since = base) => execFileSync('bash', [script, since], { cwd, encoding: 'utf8' }).trim();
  return { cwd, put, commit, scope };
}

test('CI keeps image files and website inventory updates out of the Core suite', t => {
  const repo = createRepo(t);
  repo.put('docs/assets/anyswarm-logo-light.svg');
  repo.put('docs/architecture/source-map.json');
  repo.put('docs/architecture/12-code-coverage.md');
  repo.put('website/public/anyswarm-logo.png');
  repo.commit();
  assert.equal(repo.scope(), 'full=false\nwebsite=true');
});

test('Website CI checks both homepage and Quickstart installation instructions', t => {
  const repo = createRepo(t);
  repo.put('README.md', 'Updated.\n');
  const afterReadme = repo.commit();
  assert.equal(repo.scope(), 'full=false\nwebsite=false');

  repo.put('website/src/components/InstallBar.astro');
  repo.put('docs/zh/quickstart.md');
  repo.commit();
  assert.equal(repo.scope(afterReadme), 'full=false\nwebsite=true');
});

test('CI keeps full coverage for mixed, renamed, or uncomparable changes', t => {
  const repo = createRepo(t);
  repo.put('website/src/site.ts');
  repo.put('.github/workflows/ci.yml');
  const mixed = repo.commit();
  assert.equal(repo.scope(), 'full=true\nwebsite=true');
  assert.equal(repo.scope('unavailable-base'), 'full=true\nwebsite=true');

  mkdirSync(join(repo.cwd, 'docs/assets'), { recursive: true });
  renameSync(join(repo.cwd, 'src/core/logo.svg'), join(repo.cwd, 'docs/assets/logo.svg'));
  repo.commit();
  assert.equal(repo.scope(mixed), 'full=true\nwebsite=true');
});

test('a Program SDK, adapter or contract test change selects full CI', t => {
  const repo = createRepo(t);
  for (const path of ['src/build/index.ts', 'src/run/index.ts', 'src/analysis/index.ts', 'src/adapters/index.ts',
    'src/codex/index.ts', 'scripts/anyswarm.ts', 'examples/swarm-program/cli.ts', 'test/m1/program.test.ts',
    'test/cutover/cli.test.ts', '.github/test-program.mjs', '.github/verify-installed-program.mjs']) {
    repo.put(path);
    repo.commit();
    assert.equal(repo.scope('HEAD^'), 'full=true\nwebsite=true', path);
  }
});

test('the Program gate requires executed contracts and rejects skipped, todo or failed tests', t => {
  const dir = mkdtempSync(join(tmpdir(), 'anyswarm-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'dist/test/m1'), { recursive: true });
  const gate = fileURLToPath(new URL('../../.github/test-program.mjs', import.meta.url));
  const ids = ['P08', 'W15', 'A09', 'M06', 'R06', 'E06'].flatMap(last =>
    Array.from({ length: Number(last.slice(1)) }, (_, i) => last[0] + String(i + 1).padStart(2, '0')));
  const run = (contracts: string[], extra = '') => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    writeFileSync(join(dir, 'dist/test/m1/spec.test.js'), [
      "const test = require('node:test');",
      ...contracts.map(id => "test('" + id + ": fixture', () => {});"), extra,
    ].join('\n'));
    return spawnSync(process.execPath, [gate], { cwd: dir, env, encoding: 'utf8', timeout: 15_000 });
  };
  const complete = run(ids);
  assert.equal(complete.status, 0, complete.stdout + complete.stderr);
  assert.match(complete.stdout, /50\/50/);
  const missing = run(ids.slice(0, -1), "// E06: comment only");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing passing M1 acceptance IDs E06/);
  for (const extra of ["test.skip('P01: skipped');", "test.todo('P01: todo');",
    "test('P01: failed', () => { throw new Error('fixture'); });"]) {
    const rejected = run(ids, extra);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
  }
});
