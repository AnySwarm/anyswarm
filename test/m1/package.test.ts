import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preparePackageArchive, execute } from '../fixtures/package-archive.js';

const publicEntries = {
  build: ['activationStatus', 'defineMedium', 'definePolicy', 'defineSwarm', 'waitForAny'],
  run: ['createHost', 'planSwarm', 'readOnly', 'startSwarm'],
  analysis: ['openRecord'],
  adapters: ['dispatchTool', 'localProvider', 'managedState', 'scriptExecutor'],
};

// Probe one cold ESM graph per process. Sharing a module cache across imports
// could hide a transitive dependency that an earlier entry already loaded.
async function checkPackageImports(dir: string) {
  for (const [entry, expected] of Object.entries(publicEntries)) {
    const { stdout } = await execute(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { registerHooks } from 'node:module';
         const loaded = [];
         registerHooks({
           load(url, context, next) {
             const result = next(url, context);
             loaded.push(url);
             return result;
           },
         });
         const name = '@anyswarm/core/' + process.argv[1];
         const api = await import(name);
         console.log(JSON.stringify({
           loaded, entryURL: import.meta.resolve(name), rootURL: import.meta.resolve('@anyswarm/core'),
           exports: Object.keys(api).sort(), callable: Object.values(api).every(value => typeof value === 'function'),
         }));`,
        entry,
      ],
      { cwd: dir },
    );
    const probe = JSON.parse(stdout);
    assert.deepEqual(probe.exports, expected, entry);
    assert.equal(probe.callable, true, entry);
    assert.ok(probe.loaded.includes(probe.entryURL), 'missing load evidence for ' + entry);
    assert.ok(!probe.loaded.includes(probe.rootURL), entry + ' loads the package root');
    for (const loaded of probe.loaded as string[]) {
      // Exclude the consumer's own directory names (e.g. /run/user) from boundary checks.
      const url = loaded.slice(loaded.lastIndexOf('/node_modules/') + 1);
      // Restrict deployment layers without pinning the location of each helper.
      assert.doesNotMatch(url, /\/(?:harness|sandbox|opensandbox|pi)(?:[./-]|$)|\/core\/runtime\.js$/i, entry);
      if (entry !== 'run') {
        assert.doesNotMatch(url, /\/(?:run|core\/(?:activations|bindings|supervisor)|media)\//, entry);
        assert.doesNotMatch(url, /^node:(?:sqlite|child_process|fs)(?:\/|$)/, entry);
      }
    }
  }
}

test(
  'E06: packed SDK compiles positive and negative contracts and runs without a backend installation',
  { timeout: 90000 },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'anyswarm-program-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { archive } = await preparePackageArchive(dir);
    const root = join(dir, 'node_modules/@anyswarm/core');
    await mkdir(root, { recursive: true });
    await execute('tar', ['-xzf', archive, '--strip-components=1', '-C', root]);
    await checkPackageImports(dir);
    const repo = resolve(import.meta.dirname, '../../..');
    const reference = await readFile(join(repo, 'docs/architecture/10-api-reference.md'), 'utf8');
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    for (const [entry, route] of Object.entries<{ types: string }>(manifest.exports)) {
      const declarations = await readFile(join(root, route.types), 'utf8');
      assert.ok(reference.includes(declarations.trim()), 'Missing packed API for ' + entry);
    }
    for (const name of ['CodexSessionOptions', 'HttpMediumOptions', 'DirectoryArtifactOptions', 'ProcessOptions',
      'GatewayOptions', 'DirectoryProvider', 'AgentPort', 'AttachedMedium', 'HostOptions', 'Route']) {
      assert.ok(reference.includes('export interface ' + name + ' '), 'Missing interface ' + name);
    }
    assert.match(reference, /export declare function readOnly\(/);
    assert.doesNotMatch(reference, /export declare class (DirectoryStore|Recorder)\b/);
    await copyFile(join(repo, 'test/m1/negative.ts'), join(dir, 'negative.ts'));
    await copyFile(join(root, 'examples/swarm-program/index.ts'), join(dir, 'example.ts'));
    for (const name of ['patterns', 'claims', 'codex', 'cli'])
      await copyFile(join(root, 'examples/swarm-program', name + '.ts'), join(dir, name + '.ts'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    await writeFile(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'NodeNext',
          target: 'ES2023',
          lib: ['ES2024', 'DOM'],
          strict: true,
          types: [],
          outDir: 'check',
        },
        files: ['example.ts', 'patterns.ts', 'claims.ts', 'codex.ts', 'cli.ts', 'negative.ts'],
      }),
    );
    const compiler = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')));
    await execute(process.execPath, [compiler, '--project', 'tsconfig.json'], { cwd: dir });
    const { stdout } = await execute(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { runReview } from './check/example.js';
     import { runDelegated } from './check/patterns.js';
     const review = await runReview('Hello');
     console.log(JSON.stringify({ ...review, delegated: await runDelegated('Inspect') }));`,
      ],
      { cwd: dir },
    );
    const { summary, verification, delegated } = JSON.parse(stdout);
    assert.equal(delegated.outcome, 'completed');
    assert.equal(delegated.resources, 'released');
    assert.equal(delegated.usage.activations, 2);
    assert.equal(summary.outcome, 'completed');
    assert.equal(summary.resources, 'released');
    assert.equal(summary.usage.activations, 2);
    assert.equal(verification.verdict, 'consistent');
  },
);
