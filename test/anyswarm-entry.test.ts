import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { HarnessRpcClient } from '../src/harness/project-rpc-client.js';
import { test } from 'node:test';
import { parseAnySwarmCommand } from '../scripts/anyswarm-arguments.js';

test('the CLI accepts explicit workflows and rejects ambiguous Harness invocations', () => {
  assert.match((parseAnySwarmCommand([]) as { help: string }).help, /Quickstart/);
  const foreground = parseAnySwarmCommand(['--harness', '@team/custom', '--prompt', 'first prompt']);
  assert.ok('command' in foreground && foreground.command === 'harness' && foreground.mode === 'foreground');
  assert.equal(foreground.prompt, 'first prompt');
  assert.equal((parseAnySwarmCommand(['--harness', 'notes', '--mode', 'rpc']) as { mode: string }).mode, 'rpc');
  assert.deepEqual(parseAnySwarmCommand(['run', './harness.ts', '--prompt', 'a']), {
    command: 'run', entryPath: './harness.ts', args: ['--prompt', 'a'],
  });
  assert.deepEqual(parseAnySwarmCommand(['eject', 'example', '--dir', './copy']), {
    command: 'eject', application: 'example', directory: './copy',
  });
  for (const args of [['code'], ['super'], ['-u', 'notes'], ['run', 'notes'],
    ['--harness', 'notes'], ['--harness', 'notes', '--mode', 'unknown'],
    ['--harness', 'notes', '--mode', 'rpc', '--prompt', 'extra'],
    ['--harness', 'notes', '--interaction', 'questions', '--prompt', 'no client'],
    ['--harness', 'notes', '--lifetime', 'interactive', '--prompt', 'no client']]) {
    assert.throws(() => parseAnySwarmCommand(args), /Usage: anyswarm/);
  }
});

test('one-shot package and source launches share results and keep terminal milestones out of RPC', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-launch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pkg = join(directory, 'node_modules', '@team', 'example');
  const workspace = join(directory, 'target');
  await mkdir(pkg, { recursive: true });
  await mkdir(workspace);
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ exports: { import: './harness.mjs' } }));
  const fixture = `
    console.log('module diagnostic');
    export const resolveWorkspace = ({cwd, configuration}) => configuration?.workspace ?? cwd;
    export default { apiVersion: 1, id: 'example-plugin', async run(context) {
      context.markRunning();
      context.emit({kind:'progress', summary:'private plugin payload'});
      await new Promise(resolve => setImmediate(resolve));
      return { outcome:'completed', reason:'done', result:{cwd:context.input.cwd, prompt:context.input.prompt},
        artifacts:[{path:'exported.txt'}], cleanup:{status:'complete'} };
    } };
  `;
  await writeFile(join(pkg, 'harness.mjs'), fixture);
  await writeFile(join(directory, 'harness.ts'), fixture);
  await writeFile(join(directory, 'config.ts'), 'export default { workspace: ' + JSON.stringify(workspace) + ' };');
  const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));
  const output = join(directory, 'output records');
  const terminal = join(directory, 'terminal.mjs');
  await writeFile(terminal, "Object.defineProperty(process.stdout, 'isTTY', { value: true });");
  const env = { ...process.env, XDG_CONFIG_HOME: join(directory, 'settings') };
  const terminalEnv = { ...env, NODE_OPTIONS: '--import=' + pathToFileURL(terminal).href };
  const invoke = (args: readonly string[], environment = env) =>
    promisify(execFile)(process.execPath, [cli, ...args], { cwd: directory, env: environment, timeout: 8000 });
  for (const selection of [['--harness', '@team/example'], ['run', './harness.ts']]) {
    const args = [...selection, '--config', './config.ts', '--prompt', 'same prompt', '--output-dir', output];
    const { stdout, stderr } = await invoke(args);
    assert.match(stderr, /module diagnostic/);
    assert.deepEqual(JSON.parse(stdout).result.result, { cwd: workspace, prompt: 'same prompt' });
    const { stdout: milestones } = await invoke(args, terminalEnv);
    assert.match(milestones, /Starting example-plugin\nTrace  anyswarm trace --root/);
    assert.match(milestones, /Harness running/);
    assert.match(milestones, /Artifact  exported.txt/);
    assert.match(milestones, /Cleanup  complete\nRun report/);
    assert.ok(milestones.trimEnd().endsWith("anyswarm trace --root '" + output + "'"));
    assert.doesNotMatch(milestones, /private plugin payload|module diagnostic|{"type"/);
    const explicit = await invoke([...args, '--cwd', directory]);
    assert.equal(JSON.parse(explicit.stdout).result.result.cwd, directory);
  }
  await writeFile(join(directory, 'invalid.ts'), "throw new Error('private configuration detail');");
  for (const selection of [['--harness', '@team/example'], ['run', './harness.ts']]) {
    await assert.rejects(invoke([...selection, '--config', './invalid.ts', '--prompt', 'task']), error => {
      assert.equal(error.code, 2);
      assert.equal(JSON.parse(error.stdout).code, 'INVALID_RUN_CONFIGURATION');
      assert.doesNotMatch(error.stdout + error.stderr, /private configuration detail/);
      return true;
    });
  }
  const child = spawn(process.execPath, [cli, '--harness', '@team/example', '--mode', 'rpc', '--output-dir', output],
    { cwd: directory, env: terminalEnv, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => { child.kill(); });
  const rpc = new HarnessRpcClient(child);
  await rpc.ready;
  await rpc.start({ cwd: directory, prompt: 'rpc prompt' }, { requestId: 'start' });
  assert.deepEqual((await rpc.completion)?.result, { cwd: directory, prompt: 'rpc prompt' });
});
