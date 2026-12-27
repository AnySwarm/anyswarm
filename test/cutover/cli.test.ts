import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../scripts/anyswarm.js', import.meta.url));
const example = fileURLToPath(new URL('../../examples/swarm-program/cli.js', import.meta.url));
const adapters = new URL('../../src/adapters/index.js', import.meta.url).href;

async function scratch(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-cli-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', timeout: 15000 });
    if (result.error) throw result.error;
    return result;
  }
  return { run, cwd };
}

test('run exports one structural record, inspect and verify work without loading the Program', async t => {
  const { run, cwd } = await scratch(t);
  const result = run('run', example, '--input', '"private input"', '--request-id', 'test', '--record', 'out.json');
  assert.equal(result.status, 0, result.stderr);
  const { report, verification, run: ref } = JSON.parse(result.stdout);
  assert.equal(ref.id, report.runId);
  assert.equal(report.outcome, 'completed');
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');
  assert.equal(report.usage.activations, 3);
  assert.equal(verification.verdict, 'consistent');
  const raw = await readFile(join(cwd, 'out.json'), 'utf8');
  assert.doesNotMatch(raw + result.stdout + result.stderr, /private input/);
  assert.deepEqual(JSON.parse(run('inspect', 'out.json').stdout), report);
  const verify = run('verify', 'out.json');
  assert.equal(verify.status, 0);
  assert.deepEqual(JSON.parse(verify.stdout), verification);
  assert.equal(run('run', example, '--record', 'out.json').status, 1);
  assert.equal(await readFile(join(cwd, 'out.json'), 'utf8'), raw);

  const tampered = JSON.parse(raw);
  tampered.report.usage.activations = 0;
  await writeFile(join(cwd, 'out.json'), JSON.stringify(tampered));
  const rejected = run('verify', 'out.json');
  assert.equal(rejected.status, 1);
  assert.equal(JSON.parse(rejected.stdout).verdict, 'violated');
});

test('invalid commands, ambiguous flags, old modules and failed Runs cannot succeed silently', async t => {
  const { run, cwd } = await scratch(t);
  await writeFile(join(cwd, 'old.mjs'), 'export default { apiVersion: 1, async run() {} };');
  for (const args of [
    ['start'], ['run', 'old.mjs'], ['run', example, '--prompt', 'private'],
    ['run', example, '--input', '{private'], ['run', example, '--input', '1', '--input', '2'],
    ['recover', example], ['verify', 'one', 'two'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /private/);
  }
  await writeFile(join(cwd, 'bad.mjs'), 'throw Error("private input");');
  const bad = run('run', 'bad.mjs');
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stdout + bad.stderr, /private input/);
  const failed = run('run', example, '--input', '{}');
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).report.outcome, 'failed');
});

const limits = `export const limits = {
  maxMembers: 1, maxActivations: 4, maxConcurrent: 1, maxQueue: 2, maxSubscriptions: 0,
  maxRedeliveries: 2, deadlineMs: 30000, turnMs: 3000
}`;

test('SIGINT on a TS Program requests a real stop and waits for the cleanup report', async t => {
  const { run, cwd } = await scratch(t);
  await writeFile(join(cwd, 'stop.mts'), `
    import { localProvider, scriptExecutor } from '${adapters}';
    ${limits};
    export const options = { profiles: { idle: { provider: localProvider(), executor: scriptExecutor(() => {}) } } };
    export default {
      name: 'interrupt',
      async setup(env: any) { await env.spawn({ name: 'a', profile: 'idle' }, { requestId: 'a' }); },
      async controller() { process.kill(process.pid, 'SIGINT'); }
    };
  `);
  const result = run('run', 'stop.mts');
  assert.equal(result.status, 130, result.stderr);
  const { report } = JSON.parse(result.stdout);
  assert.equal(report.outcome, 'cancelled');
  assert.equal(report.resources, 'released');
  assert.equal(report.execution, 'stopped');
});

test('recover reopens the same durable Run without replaying setup and handles terminal retries', async t => {
  const { run, cwd } = await scratch(t);
  await writeFile(join(cwd, 'resume.mjs'), `
    import { localProvider, scriptExecutor } from '${adapters}';
    import { existsSync, writeFileSync } from 'node:fs';
    ${limits};
    export const options = {
      directory: 'runs', durable: true, version: 'v1',
      profiles: { worker: { provider: localProvider(), executor: scriptExecutor(async port => {
        if (!existsSync('started')) {
          writeFileSync('started', 'yes');
          process.kill(process.pid, 'SIGKILL');
        }
        const [out] = await port.bindings();
        await port.invoke(out.medium, 'append', { topic: 'answer', data: 42 }, { requestId: 'publish' });
      }) } }
    };
    export default {
      name: 'resume',
      async setup(env) {
        writeFileSync('setup', 'once', { flag: 'wx' });
        const m = await env.mount('out', {
          adapter: 'm1.stream', ownership: 'owned', config: { topics: ['answer'] }
        }, { requestId: 'mount' });
        const a = await env.spawn({ name: 'a', profile: 'worker' }, { requestId: 'a' });
        await env.bind(a, m, [{ topic: 'answer', ops: ['append'] }], { requestId: 'access', ifVersion: 0 });
        await env.finishOn({ medium: m, topic: 'answer' }, { requestId: 'finish' });
        await env.activate(a, null, { requestId: 'start' });
      }
    };
  `);
  const interrupted = run('run', 'resume.mjs');
  assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr);
  const { run: ref } = JSON.parse(interrupted.stderr.split('\n').find(line => line.startsWith('{"run":'))!);
  for (const terminal of [false, true]) {
    const recovered = run('recover', 'resume.mjs', '--run', ref.id);
    assert.equal(recovered.status, 0, recovered.stderr);
    const response = JSON.parse(recovered.stdout);
    assert.deepEqual(response.run, ref);
    assert.equal(response.report.outcome, 'completed');
    assert.equal(response.report.resources, 'released');
    assert.equal(response.report.evidence, 'partial');
    if (terminal) assert.equal(response.verification, null);
    else assert.equal(response.verification.verdict, 'inconclusive');
  }
});

test('verify rejects incomplete and malformed cleanup reports from an otherwise intact record', async t => {
  const { run, cwd } = await scratch(t);
  assert.equal(run('run', example, '--record', 'valid.json').status, 0);
  const original = JSON.parse(await readFile(join(cwd, 'valid.json'), 'utf8'));
  for (const field of ['execution', 'resources', 'artifacts', 'unresolved', 'result']) {
    const copy = structuredClone(original);
    delete copy.report[field];
    await writeFile(join(cwd, 'edited.json'), JSON.stringify(copy));
    const result = run('verify', 'edited.json');
    assert.equal(result.status, 1, field);
    assert.equal(JSON.parse(result.stdout).verdict, 'inconclusive', field);
  }
  for (const patch of [{ execution: 'invalid' }, { resources: false }, { artifacts: null }, { unresolved: [1] }]) {
    await writeFile(join(cwd, 'edited.json'), JSON.stringify({ ...original, report: { ...original.report, ...patch } }));
    assert.equal(run('verify', 'edited.json').status, 1);
  }
});
