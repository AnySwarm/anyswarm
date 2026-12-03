import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HarnessRpcClient } from '../src/harness/project-rpc-client.js';
import { test } from 'node:test';
import { parseAnySwarmCommand } from '../scripts/anyswarm-arguments.js';

test('the installed host accepts generic selections while explicit protocols retain their dispatch', () => {
  assert.deepEqual(parseAnySwarmCommand([]), { command: 'tui' });
  const selected = parseAnySwarmCommand(['-u', '@team/custom', 'first', 'prompt']);
  assert.ok('command' in selected && selected.command === 'use' && selected.mode === 'auto');
  assert.equal(selected.prompt, 'first prompt');
  const action = parseAnySwarmCommand(['-u', './harness.ts', '--cmd', '/prepare demo']);
  assert.ok('command' in action && action.command === 'use' && action.mode === 'action');
  assert.equal(action.slash, '/prepare demo');
  const fallback = parseAnySwarmCommand(['example-plugin', '--headless', 'search'], { 'example-plugin': 'module' });
  assert.ok('command' in fallback && fallback.command === 'use' && fallback.mode === 'headless');
  assert.equal(fallback.harness, 'example-plugin');
  assert.equal((parseAnySwarmCommand(['--harness', 'notes', '--mode', 'rpc']) as {mode:string}).mode, 'rpc');
  assert.deepEqual(parseAnySwarmCommand(['run', './harness.ts', '--prompt', 'a']), { command:'run', entryPath:'./harness.ts', args:['--prompt','a'] });
  assert.deepEqual(parseAnySwarmCommand(['eject', 'example', '--dir', './copy']), { command:'eject', application:'example', directory:'./copy' });
  for (const args of [['super'], ['-u', 'h', '--headless', '--rpc'], ['-u', 'h', '--rpc', 'prompt'],
    ['-u', 'h', '--cmd', 'not-a-slash'], ['-u', 'h', '--prompt', 'one', 'two']]) {
    assert.throws(() => parseAnySwarmCommand(args), /Usage: anyswarm/);
  }
});

test('the generic host resolves a project package and a TS file and keeps streaming, actions and RPC distinct', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-launch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pkg = join(directory, 'node_modules', '@team', 'example');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ exports: { import: './harness.mjs' } }));
  const fixture = `
    console.log('module diagnostic');
    export const slashActions = {
      prepare({args, cwd, configuration}) {
        console.log('action diagnostic');
        return { args, cwd, configuration };
      },
      check() {
        return { kind: 'action-report', exitCode: 2, result: { ok: false, missing: ['test prerequisite'] } };
      },
      begin({args, cwd}) {
        return { kind: 'start-run', cwd, prompt: args, configuration: { concurrency: 3 } };
      },
    };
    export const resolveWorkspace = ({cwd, configuration}) => configuration?.workspace ?? cwd;
    export default { apiVersion: 1, id: 'example-plugin', async run(context) {
      context.markRunning();
      context.emit({kind:'progress', summary:'plugin active'});
      if (context.input.prompt === 'trace the action') context.emit({kind:'trace.request', runDirectory:context.outputDir});
      if (context.input.prompt === 'where') return {outcome:'completed',reason:'done',result:context.input.cwd,artifacts:[],cleanup:{status:'complete'}};
      return { outcome:'completed',reason:'done',result:{prompt:context.input.prompt, config:context.configuration ?? null},
        artifacts:[],cleanup:{status:'complete'} };
    } };
  `;
  await writeFile(join(pkg, 'harness.mjs'), fixture);
  await writeFile(join(directory, 'harness.ts'), fixture);
  await writeFile(join(directory, 'config.ts'), 'export default { concurrency: 2 };');
  const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));
  const output = join(directory, 'output');
  const env = { ...process.env, XDG_CONFIG_HOME: join(directory, 'settings') };
  const invoke = (args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: directory, env, timeout: 8000 });
  for (const args of [
    ['-u', '@team/example', '--headless', 'same prompt'],
    ['run', '@team/example', 'same prompt'],
    ['-u', './harness.ts', 'same prompt'],
    ['run', './harness.ts', 'same prompt'],
  ]) {
    const { stdout, stderr } = await invoke([...args, '--output-dir', output]);
    assert.match(stderr, /module diagnostic/);
    const frames = stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.ok(frames.some(frame => frame.type === 'event' && frame.event.summary === 'plugin active'));
    assert.equal(frames.filter(frame => frame.type === 'result').length, 1);
    assert.equal(frames.at(-1).result.result.prompt, 'same prompt');
    assert.equal(frames.at(-1).result.cleanup.status, 'complete');
  }
  for (const selection of [['-u', '@team/example'], ['run', './harness.ts']]) {
    const { stdout, stderr } = await invoke([...selection, '--config', './config.ts', '--cmd', '/prepare scenario other']);
    assert.deepEqual(JSON.parse(stdout), { args: 'scenario other', cwd: directory, configuration: { concurrency: 2 } });
    assert.match(stderr, /action diagnostic/);
  }
  await assert.rejects(invoke(['-u', '@team/example', '--cmd', '/check']), (error: { code: number; stdout: string }) => {
    assert.equal(error.code, 2);
    assert.deepEqual(JSON.parse(error.stdout), { ok: false, missing: ['test prerequisite'] });
    return true;
  });
  const started = await invoke(['-u', '@team/example', '--cmd', '/begin trace the action', '--output-dir', output]);
  assert.match(started.stderr, /Live Trace URL http:\/\/127\.0\.0\.1:/);
  assert.match(started.stderr, /Replay with anyswarm trace --root/);
  const startedEvents = started.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(startedEvents.filter(frame => frame.type === 'result').length, 1);
  assert.deepEqual(startedEvents.at(-1).result.result, { prompt: 'trace the action', config: { concurrency: 3 } });
  const workspace = join(directory, 'target');
  await mkdir(workspace);
  await writeFile(join(directory, 'workspace.ts'), 'export default { workspace: ' + JSON.stringify(workspace) + ' };');
  for (const [extra, expected] of [[[], workspace], [['--cwd', directory], directory]] as const) {
    const run = await invoke(['-u', '@team/example', '--headless', '--config', './workspace.ts', '--output-dir', output, ...extra, 'where']);
    assert.equal(JSON.parse(run.stdout.trim().split('\n').at(-1)!).result.result, expected);
  }
  await assert.rejects(invoke(['-u', '@team/example', '--cmd', '/missing']), error => {
    assert.match((error as { stderr: string }).stderr, /no standalone/);
    return true;
  });
  const child = spawn(process.execPath, [cli, '-u', '@team/example', '--rpc', '--output-dir', output], { cwd: directory, env });
  t.after(() => { child.kill(); });
  const rpc = new HarnessRpcClient(child);
  await rpc.ready;
  await rpc.start({ cwd: directory, prompt: 'rpc prompt' }, { requestId: 'start' });
  assert.deepEqual((await rpc.completion)?.result, { prompt: 'rpc prompt', config: null });
});

test('the launcher loads the ordinary collaboration configurations without experiment fixture requirements', async t => {
  const { builtinConfiguration } = await import('../scripts/anyswarm-harnesses.js');
  const environment = {
    ANYSWARM_MODEL_URL: 'http://127.0.0.1:1/v1/responses',
    ANYSWARM_LEAD_WORKER_GITEA_ORIGIN: 'http://127.0.0.1:1', ANYSWARM_LEAD_WORKER_GITEA_OWNER: 'test', ANYSWARM_LEAD_WORKER_GITEA_ADMIN_TOKEN: 'test',
    ANYSWARM_PEERMESH_GITEA_ORIGIN: 'http://127.0.0.1:1', ANYSWARM_PEERMESH_GITEA_OWNER: 'test', ANYSWARM_PEERMESH_GITEA_TOKEN: 'test',
    ANYSWARM_PEERMESH_MATTERMOST_ORIGIN: 'http://127.0.0.1:1', ANYSWARM_PEERMESH_MATTERMOST_TEAM_ID: 'test', ANYSWARM_PEERMESH_MATTERMOST_TOKEN: 'test',
    ANYSWARM_PEERMESH_BOARD_MYSQL_DSN: 'mysql://test@127.0.0.1:1/test', ANYSWARM_PEERMESH_BOARD_SOURCE: process.cwd(),
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  for (const name of ['messages', 'peermesh', 'substrate', 'lead-worker']) {
    const config = await builtinConfiguration(name);
    assert.equal(typeof config.image, 'string', name);
    assert.ok(config.sandbox, name);
    assert.ok(config.models, name);
    assert.equal(config.models.default.upstream.url, 'http://127.0.0.1:1/v1/responses');
  }
});
