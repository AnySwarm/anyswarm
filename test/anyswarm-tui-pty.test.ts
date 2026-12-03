import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { installNativeNotesExample } from './fixtures/notes-installed-package.js';

test('the candidate CLI streams questions, Agent controls and continuous input in a real Linux terminal', {
  skip: process.platform !== 'linux', timeout: 45_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-pty-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const installed = process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE ? await installNativeNotesExample() : undefined;
  if (installed) t.after(installed.close);
  const wrapper = installed ? join(installed.directory, 'node_modules/.bin/anyswarm') : join(directory, 'anyswarm');
  if (!installed) {
    const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));
    await writeFile(wrapper, '#!/bin/sh\nexec ' + "'" + process.execPath.replaceAll("'", "'\\''") + "' '" + cli.replaceAll("'", "'\\''") + "' \"$@\"\n");
    await chmod(wrapper, 0o700);
  }
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-basic.py', import.meta.url)), wrapper, directory], {
    timeout: 40_000, maxBuffer: 1024 * 1024,
  });
  t.diagnostic(stdout.trim());
});

async function candidate(t: import('node:test').TestContext) {
  const installed = process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE ? await installNativeNotesExample() : undefined;
  if (installed) t.after(installed.close);
  const root = installed ? join(installed.directory, 'node_modules/@anyswarm/core') : fileURLToPath(new URL('../..', import.meta.url));
  if (installed) t.diagnostic('Candidate archive SHA-256 ' + installed.metadata.sha256);
  return { root, cli: join(root, 'dist/scripts/anyswarm.js'), dependencies: installed ? join(installed.directory, 'node_modules') : join(root, 'node_modules') };
}

async function executable(directory: string, cli: string) {
  const wrapper = join(directory, 'anyswarm');
  await writeFile(wrapper, '#!/bin/sh\nexec ' + "'" + process.execPath.replaceAll("'", "'\\''") + "' '" + cli.replaceAll("'", "'\\''") + "' \"$@\"\n");
  await chmod(wrapper, 0o700);
  return wrapper;
}

test('quitting an idle successful interactive task preserves its exit status after cleanup', {
  skip: process.platform !== 'linux', timeout: 30_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-exit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { cli } = await candidate(t);
  const wrapper = await executable(directory, cli);
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-exit.py', import.meta.url)),
    wrapper, directory], { timeout: 25_000, maxBuffer: 1024 * 1024 });
  t.diagnostic(stdout.trim());
});

test('a failed Harness switch blocks prompt submission until a working Harness is selected', {
  skip: process.platform !== 'linux', timeout: 45_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-switch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { cli } = await candidate(t);
  const wrapper = await executable(directory, cli);
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-switch.py', import.meta.url)),
    wrapper, directory], { timeout: 40_000, maxBuffer: 1024 * 1024 });
  t.diagnostic(stdout.trim());
});

test('the terminal Trace Viewer follows the default Run root and explicit directory changes', {
  skip: process.platform !== 'linux', timeout: 45_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-trace-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { cli } = await candidate(t);
  const wrapper = await executable(directory, cli);
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-trace.py', import.meta.url)),
    wrapper, directory], { timeout: 40_000, maxBuffer: 1024 * 1024 });
  t.diagnostic(stdout.trim());
});

for (const action of ['quit', 'switch', 'stop']) test('Personal observation ' + action + ' uses the shared terminal with independent background ownership', {
  skip: process.platform !== 'linux', timeout: 45_000,
}, async t => {
  const { cp, mkdir, readFile, symlink } = await import('node:fs/promises');
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'anys-observer-'));
  let background: import('node:child_process').ChildProcess | undefined;
  t.after(async () => {
    if (background && background.exitCode === null && background.signalCode === null) { const ended = once(background, 'exit'); background.kill(); await ended; }
    await rm(directory, { recursive: true, force: true });
  });
  const selected = await candidate(t);
  // Clone executable trees into a test-only package. The selected candidate installation stays intact.
  const shadow = join(directory, 'observer-host');
  await mkdir(shadow);
  await cp(join(selected.root, 'package.json'), join(shadow, 'package.json'));
  await cp(join(selected.root, 'dist'), join(shadow, 'dist'), { recursive: true });
  await symlink(selected.dependencies, join(shadow, 'node_modules'));
  const application = join(shadow, 'dist/examples/super');
  await mkdir(application, { recursive: true });
  await writeFile(join(application, 'config.js'), 'export default { sandbox:{}, models:{default:{}}, image:"no-worker-allocated" };\n');
  await writeFile(join(application, 'project.js'), `
import { createHarnessSession } from '@anyswarm/core';
import { writeFile } from 'node:fs/promises';
export default { apiVersion:1, id:'personal-observer-fixture', lifetimes:['interactive'], async run() { throw new Error('The observer must attach without starting the application Harness'); } };
export async function observe({cwd}) {
  const session = createHarnessSession({ apiVersion:1, id:'background-proxy', lifetimes:['interactive'], input:true,
    inputDescriptor:{commands:['@router']}, async run(context) {
    context.registerInput(text => {
      context.emit({kind:'fixture', summary:'ROUTER_INPUT ' + text});
      return {handled:true};
    });
    context.markRunning();
    context.updateStatus({business:{summary:'BACKGROUND_OBSERVER_READY'}});
    await new Promise(resolve => context.signal.addEventListener('abort', resolve, {once:true}));
    process.kill(Number(process.env.TUI_BACKGROUND_PID), 'SIGTERM');
    await writeFile(process.env.TUI_STOPPED, 'stopped');
    return {outcome:'cancelled',reason:'owner-stop',artifacts:[],cleanup:{status:'complete'}};
  } }, {lifetime:'interactive',outputRoot:${JSON.stringify(join(directory, 'proxy-runs'))}});
  await session.start({cwd,prompt:'Observe the independently running process'}, {requestId:'observer-connect'});
  return {session,close:()=>writeFile(process.env.TUI_DISCONNECTED, 'disconnected')};
}
`);
  const heartbeat = join(directory, 'heartbeat');
  const child = spawn(process.execPath, ['-e', `const fs=require('node:fs');let sequence=0;function tick(){fs.writeFileSync(process.argv[1],String(++sequence));}tick();setInterval(tick,40);process.stdout.write('ready\\n');`, heartbeat], { stdio: ['ignore', 'pipe', 'ignore'] });
  background = child;
  await once(child.stdout!, 'data');
  const wrapper = await executable(directory, join(shadow, 'dist/scripts/anyswarm.js'));
  const stopped = join(directory, 'stopped');
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-observer.py', import.meta.url)), wrapper, directory,
    String(child.pid), heartbeat, join(directory, 'disconnected'), stopped, action], { timeout: 35_000, maxBuffer: 1024 * 1024 });
  if (action === 'stop') {
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    const assert = await import('node:assert/strict');
    assert.equal(child.signalCode, 'SIGTERM');
    assert.equal(await readFile(stopped, 'utf8'), 'stopped');
  }
  t.diagnostic(stdout.trim());
});

test('the packaged public Board example streams two live commits in a Linux terminal', {
  skip: process.platform !== 'linux', timeout: 45_000,
}, async t => {
  const { cp, readFile } = await import('node:fs/promises');
  const directory = await mkdtemp(join(tmpdir(), 'anys-live-board-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const selected = await candidate(t);
  const example = join(directory, 'board');
  await cp(join(selected.root, 'examples/services/persistent-board'), example, { recursive: true });
  const wrapper = await executable(directory, selected.cli);
  const config = process.env.ANYSWARM_HARNESS_SESSION_SANDBOX_CONFIG
    ? JSON.parse(await readFile(process.env.ANYSWARM_HARNESS_SESSION_SANDBOX_CONFIG, 'utf8')) : undefined;
  const env = { ...process.env, OPEN_SANDBOX_ENDPOINT: config?.endpoint ?? config?.lifecycleBaseUrl ?? 'http://127.0.0.1:1/v1',
    OPEN_SANDBOX_API_KEY: config?.apiKey ?? 'no-Agent-allocation', ANYSWARM_ADVERTISE_HOST: config?.advertiseHost ?? '127.0.0.1',
    // The Board Harness never spawns an Agent. An explicit image avoids provisioning one for this probe.
    ANYSWARM_WORKER_IMAGE: process.env.ANYSWARM_CORE_TEST_IMAGE ?? 'anyswarm-service-test:unused' };
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-board.py', import.meta.url)), wrapper, directory, join(example, 'live.ts')], {
    env, timeout: 35_000, maxBuffer: 1024 * 1024,
  });
  t.diagnostic(stdout.trim());
});
