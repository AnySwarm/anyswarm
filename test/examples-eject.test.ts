import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { init, parse } from 'es-module-lexer';
import { transformAuthorSource } from '../src/harness/typescript-loader.js';
import { execute, installNotesExample } from './fixtures/notes-installed-package.js';

function moduleReferences(filename: string, text: string): string[] {
  return parse(transformAuthorSource(text, filename))[0]
    .flatMap(reference => reference.n === undefined ? [] : [reference.n]);
}

test('the three collaboration exports contain their dependency graph and execute edited source outside the checkout', {
  timeout: 240_000,
}, async t => {
  await init;
  const installed = await installNotesExample();
  t.after(installed.close);
  const { directory, env, metadata } = installed;
  const cli = join(directory, 'node_modules/.bin/anyswarm');
  const input = join(directory, 'real-input-boundary');
  await mkdir(input);
  await writeFile(join(input, 'source.ts'), 'export const boundary = "unchanged";\n');
  const invalidConfig = join(directory, 'invalid-config.ts');
  await writeFile(invalidConfig, `export default {
    channel: 'invalid channel', workTimeoutMs: 0, turnTimeoutMs: 0,
    image: 'never-allocated', sandbox: {}, models: {}, model: 'default', executor: 'pi',
  };\n`);

  for (const name of ['subagents', 'first-harness', 'parallel-swarm']) {
    await t.test(name, async () => {
      const source = join(directory, 'node_modules/@anyswarm/core', name === 'subagents' ? 'use-cases' : 'examples', name);
      const manifest = JSON.parse(await readFile(join(source, 'eject.json'), 'utf8'));
      const target = join(directory, `export-${name}`);
      await execute(cli, ['eject', name, '--dir', target], { cwd: directory, env, timeout: 60_000 });
      const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
      assert.equal(pkg.scripts.start, `anyswarm run ./${manifest.entry}`);
      assert.equal(pkg.dependencies['@anyswarm/core'], 'file:./.anyswarm-sdk/core.tgz');
      assert.ok(manifest.files.includes('AGENTS.md'));
      assert.ok(manifest.files.includes('README.md'));
      assert.ok(manifest.files.includes('config.ts'));
      for (const file of manifest.files) {
        const text = await readFile(join(target, file), 'utf8');
        assert.equal(text, await readFile(join(source, file), 'utf8'), `${name}/${file}`);
        if (!file.endsWith('.ts')) continue;
        for (const reference of moduleReferences(file, text)) {
          if (reference.startsWith('node:')) continue;
          if (reference.startsWith('.')) {
            const dependency = posix.normalize(posix.join(posix.dirname(file), reference)).replace(/\.js$/, '.ts');
            assert.ok(manifest.files.includes(dependency), `${name}/${file} is missing exported dependency ${reference}`);
          } else {
            assert.equal(reference, '@anyswarm/core', `${name}/${file} must use the public SDK or an explicit manifest dependency`);
          }
        }
      }
      const provenance = JSON.parse(await readFile(join(target, 'anyswarm-source.json'), 'utf8'));
      assert.equal(provenance.application, name);
      assert.equal(provenance.sdk.version, metadata.version);
      assert.equal(provenance.sdk.archiveSha256,
        createHash('sha256').update(await readFile(join(target, '.anyswarm-sdk/core.tgz'))).digest('hex'));
      await execute('npm', ['install', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: target, env, timeout: 60_000,
      });
      const entry = join(target, manifest.entry);
      const original = await readFile(entry, 'utf8');
      const edited = original.replace(`id: '${name}'`, `id: 'edited-${name}'`);
      assert.notEqual(edited, original);
      await writeFile(entry, edited);
      let result;
      await assert.rejects(execute('npm', ['run', '--silent', 'start', '--',
        '--config', invalidConfig, '--cwd', input, '--prompt', 'Inspect this source boundary',
        '--output-dir', join(directory, 'runs', name)], { cwd: target, env, timeout: 20_000 }), error => {
        assert.equal(error.code, 2, error.stdout + error.stderr);
        result = JSON.parse(error.stdout.trim()).result;
        return true;
      });
      assert.equal(result.harness.id, `edited-${name}`);
      assert.equal(result.outcome, 'failed');
      assert.equal(result.failure.code, 'INVALID_RUN_CONFIGURATION');
      assert.equal(result.cleanup.status, 'complete');
      assert.equal(result.cwd, input);
      assert.equal(await readFile(result.prompt.path, 'utf8'), 'Inspect this source boundary');
      assert.equal(await readFile(join(input, 'source.ts'), 'utf8'), 'export const boundary = "unchanged";\n');
      assert.ok(dirname(target) === directory);
    });
  }
  t.diagnostic(`candidate=${metadata.sha256}; actual model/Sandbox execution is a separate acceptance run`);
});
