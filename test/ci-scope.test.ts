import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/ci-scope.sh', import.meta.url));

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
  assert.equal(repo.scope(), 'full=false\nwebsite=true\ninstaller=false');
});

test('CI only adds the focused installer checks for installer inputs', t => {
  const repo = createRepo(t);
  repo.put('README.md', 'Updated.\n');
  const afterReadme = repo.commit();
  assert.equal(repo.scope(), 'full=false\nwebsite=false\ninstaller=false');

  repo.put('website/src/components/InstallBar.astro');
  repo.put('docs/zh/quickstart.md');
  repo.commit();
  assert.equal(repo.scope(afterReadme), 'full=false\nwebsite=true\ninstaller=true');
});

test('CI keeps full coverage for mixed, renamed, or uncomparable changes', t => {
  const repo = createRepo(t);
  repo.put('website/src/site.ts');
  repo.put('.github/workflows/ci.yml');
  const mixed = repo.commit();
  assert.equal(repo.scope(), 'full=true\nwebsite=true\ninstaller=false');
  assert.equal(repo.scope('unavailable-base'), 'full=true\nwebsite=true\ninstaller=false');

  mkdirSync(join(repo.cwd, 'docs/assets'), { recursive: true });
  renameSync(join(repo.cwd, 'src/core/logo.svg'), join(repo.cwd, 'docs/assets/logo.svg'));
  repo.commit();
  assert.equal(repo.scope(mixed), 'full=true\nwebsite=true\ninstaller=false');
});
