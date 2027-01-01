// Exercise an installed package from a consumer directory, without loading the
// checkout's dist files or resolving its self-reference in place of the archive.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function verifyInstalledProgram(consumer, env = process.env) {
  const modules = resolve(consumer, 'node_modules');
  const root = join(modules, '@anyswarm/core');
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@anyswarm/core');
  assert.notEqual(pkg.private, true);
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies']) {
    assert.deepEqual(Object.keys(pkg[key] ?? {}), [], 'Unexpected runtime dependency in ' + key);
  }
  assert.deepEqual(Object.keys(pkg.bin), ['anyswarm']);
  const files = await readdir(root, { recursive: true });
  for (const path of files) {
    assert.doesNotMatch(path, /^(?:dist\/)?(?:src\/(?:native(?:\/|$)|harness(?:\/|$)|core\/(?:runtime\.|sandbox|agent-service\.|services\.))|use-cases\/|scripts\/swarm\.|examples\/(?!swarm-program(?:\/|$)|README\.md$))/);
  }

  const cwd = await mkdtemp(resolve(consumer, 'program-smoke-'));
  try {
    const options = { cwd, env, timeout: 30_000 };
    for (const name of ['index', 'patterns']) {
      await copyFile(join(root, 'dist/examples/swarm-program', name + '.js'), join(cwd, name + '.mjs'));
    }
    await execute(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import * as sdk from '@anyswarm/core';
      import { runReview } from './index.mjs';
      import { runDelegated } from './patterns.mjs';
      assert.deepEqual(Object.keys(sdk).sort(), ['createHost', 'defineMedium', 'definePolicy', 'defineSwarm', 'mcp', 'openRecord', 'planSwarm', 'readOnly', 'startSwarm']);
      for (const [path, names] of Object.entries({
        build: ['defineMedium', 'definePolicy', 'defineSwarm'], run: ['createHost', 'planSwarm', 'readOnly', 'startSwarm'], analysis: ['openRecord']
      })) {
        const api = await import('@anyswarm/core/' + path);
        for (const name of names) assert.equal(api[name], sdk[name]);
      }
      for (const path of ['adapters', 'process', 'codex', 'http', 'gateway', 'sessions']) await import('@anyswarm/core/' + path);
      const { summary, verification } = await runReview('review');
      assert.equal(verification.verdict, 'consistent');
      for (const report of [summary, await runDelegated('delegate')]) {
        assert.equal(report.outcome, 'completed');
        assert.equal(report.execution, 'stopped');
        assert.equal(report.resources, 'released');
        assert.equal(report.usage.activations, 2);
      }
    `], options);

    const runner = join(root, 'dist/examples/swarm-program/expressiveness/index.js');
    const { stdout: exampleOutput } = await execute(process.execPath, [runner], options);
    const { examples, claims: policies, mode } = JSON.parse(exampleOutput);
    assert.equal(mode, 'deterministic');
    assert.deepEqual(examples.map(e => e.name).sort(), [
      'agensh', 'board', 'compiler', 'legionWithBoard', 'legionWithoutBoard',
      'researchAgreement', 'researchConflict', 'researchOne', 'scalemas', 'single', 'teams',
    ]);
    for (const e of examples) {
      assert.equal(e.execution, 'stopped', e.name);
      assert.equal(e.resources, 'released', e.name);
      assert.equal(e.verdict, 'consistent', e.name);
    }
    assert.equal(examples.find(e => e.name === 'single').activations, 1);
    assert.deepEqual(policies.map(p => p.first), [4, 1, 0]);
    assert.equal(policies[2].afterReady, 1);

    const cli = join(modules, '.bin/anyswarm');
    const version = await execute(cli, ['--version'], options);
    assert.equal(version.stdout.trim(), pkg.version, 'The installed CLI reports a different version');
    await copyFile(join(root, 'examples/swarm-program/cli.ts'), join(cwd, 'program.mts'));
    const command = async (...args) => JSON.parse((await execute(cli, args, options)).stdout);
    const { run, report, verification } = await command('run', './program.mts', '--input', '"example"', '--record', 'record.json');
    assert.equal(report.runId, run.id);
    assert.equal(report.outcome, 'completed');
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'released');
    assert.equal(verification.verdict, 'consistent');
    assert.equal((await command('inspect', 'record.json')).runId, run.id);
    assert.deepEqual(await command('verify', 'record.json'), verification);
    await copyFile(join(root, 'examples/swarm-program/claims.ts'), join(cwd, 'claims.mts'));
    const claims = await command('run', './claims.mts');
    assert.equal(claims.report.outcome, 'completed');
    assert.equal(claims.report.resources, 'released');
    assert.equal(claims.verification.verdict, 'consistent');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('Expected an installed consumer directory');
  await verifyInstalledProgram(process.argv[2]);
}
