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
  const wrapper = installed ? join(installed.directory, 'node_modules/.bin/anys') : join(directory, 'anys');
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
  const wrapper = join(directory, 'anys');
  await writeFile(wrapper, '#!/bin/sh\nexec ' + "'" + process.execPath.replaceAll("'", "'\\''") + "' '" + cli.replaceAll("'", "'\\''") + "' \"$@\"\n");
  await chmod(wrapper, 0o700);
  return wrapper;
}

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
  const workspace = join(directory, 'workspace');
  const hostWork = join(directory, 'background-work');
  const stateHome = join(directory, 'state');
  await mkdir(workspace);
  await mkdir(hostWork);
  const socket = join(directory, 'observer.sock');
  const heartbeat = join(directory, 'heartbeat');
  const stopped = join(directory, 'stopped');
  const disconnected = join(directory, 'disconnected');
  const env = { ...process.env, XDG_STATE_HOME: stateHome, TUI_SOCKET: socket,
    TUI_HEARTBEAT: heartbeat, TUI_STOPPED: stopped, TUI_DISCONNECTED: disconnected };
  await writeFile(join(application, 'project.js'), `
import { HarnessRpcClient } from '@anyswarm/core';
import { connect } from 'node:net';
import { writeFile } from 'node:fs/promises';
export default { apiVersion:1, id:'super', lifetimes:['interactive'], async run() { throw new Error('Expected an observer connection'); } };
export async function observe({ cwd }) {
  if (cwd !== ${JSON.stringify(workspace)}) throw new Error('Unexpected observer launch directory');
  const socket = connect(process.env.TUI_SOCKET);
  const session = new HarnessRpcClient({
    stdin:socket, stdout:socket, on:socket.on.bind(socket), off:socket.off.bind(socket),
  });
  await session.ready;
  return {session, close() { socket.destroy(); return writeFile(process.env.TUI_DISCONNECTED, 'disconnected'); }};
}
`);
  const owner = join(application, 'owner.mjs');
  await writeFile(owner, `
import { createHarnessSession } from '@anyswarm/core';
import { runProjectRpc } from '../../src/harness/project-rpc.js';
import { createServer } from 'node:net';
import { PassThrough } from 'node:stream';
import { writeFile } from 'node:fs/promises';
const session = createHarnessSession({ apiVersion:1, id:'super', lifetimes:['interactive'], async run(context) {
  const stopped = new Promise(resolve => context.signal.addEventListener('abort', resolve, {once:true}));
  let sequence = 0;
  const tick = () => void writeFile(process.env.TUI_HEARTBEAT, String(++sequence)).catch(() => {});
  const timer = setInterval(tick, 80);
  tick();
  context.markRunning();
  context.updateStatus({business:{summary:'BACKGROUND_OBSERVER_READY'}});
  process.stdout.write('ready');
  await stopped;
  clearInterval(timer);
  await writeFile(process.env.TUI_STOPPED, 'stopped');
  return {outcome:'cancelled',reason:'owner-stop',artifacts:[],cleanup:{status:'complete'}};
} }, {lifetime:'interactive'});
const server = createServer(socket => {
  // The socket is an observer; its EOF leaves the owner's input stream open.
  const inbound = new PassThrough();
  socket.on('data', chunk => inbound.write(chunk)).on('error', () => {});
  const write = record => new Promise(done => {
    if (socket.destroyed) done();
    else socket.write(JSON.stringify(record) + '\\n', done);
  });
  void runProjectRpc(session, inbound, write, process.cwd()).finally(() => socket.end());
});
await new Promise(resolve => server.listen(process.env.TUI_SOCKET, resolve));
await session.start({cwd:${JSON.stringify(hostWork)},prompt:'Run independently of the terminal'}, {requestId:'background-start'});
process.on('SIGTERM', () => void session.stop({requestId:'background-signal'}));
await session.completion;
await new Promise(resolve => server.close(resolve));
`);
  const child = spawn(process.execPath, [owner], { cwd: workspace, env, stdio: ['ignore', 'pipe', 'inherit'] });
  background = child;
  await Promise.race([once(child.stdout!, 'data'), once(child, 'exit').then(() => { throw new Error('Background host exited before readiness'); })]);
  const wrapper = await executable(directory, join(shadow, 'dist/scripts/anyswarm.js'));
  const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-observer.py', import.meta.url)), wrapper, directory,
    String(child.pid), heartbeat, disconnected, stopped, action], { env, timeout: 35_000, maxBuffer: 1024 * 1024 });
  if (action === 'stop') {
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    const assert = await import('node:assert/strict');
    assert.equal(child.exitCode, 0);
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
