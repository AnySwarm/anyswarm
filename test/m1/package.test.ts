import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preparePackageArchive, execute } from '../fixtures/notes-installed-package.js';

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
    const repo = resolve(import.meta.dirname, '../../..');
    await copyFile(join(repo, 'test/m1/negative.ts'), join(dir, 'negative.ts'));
    await copyFile(join(root, 'examples/swarm-program/index.ts'), join(dir, 'example.ts'));
    await copyFile(join(root, 'examples/swarm-program/patterns.ts'), join(dir, 'patterns.ts'));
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
        files: ['example.ts', 'patterns.ts', 'negative.ts'],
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
