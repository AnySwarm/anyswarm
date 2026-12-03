import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createHarnessSession } from '../src/core/index.js';
import { runTraceCommand } from '../src/trace-viewer/command.mjs';
import { startTraceServer } from '../src/trace-viewer/server.mjs';
import { defaultRunRoot } from '../src/trace-viewer/run-root.mjs';

test('default Trace waits for and discovers the same default output written by a real HarnessSession', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-trace-default-'));
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(directory, 'state');
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
    await rm(directory, {recursive: true, force: true});
  });
  const input = join(directory, 'input');
  await mkdir(input);
  const viewer = await runTraceCommand(['--port', '0']);
  t.after(() => viewer.close());
  const root = join(directory, 'state', 'anyswarm', 'runs');
  assert.equal(viewer.root, root);
  assert.deepEqual(await (await fetch(viewer.url + '/api/runs')).json(), {runs: [], root, rootStatus: 'missing'});
  const session = createHarnessSession({
    apiVersion: 1, id: 'default-root', async run() {
      return {outcome: 'completed', reason: 'written', result: {message: 'Result is discoverable'},
        artifacts: [], export: {status: 'complete'}, cleanup: {status: 'complete'}};
    },
  });
  await session.start({cwd: input, prompt: 'Test the normal output path'}, {requestId: 'start'});
  const result = (await session.completion)!;
  assert.equal(dirname(dirname(result.reportPath!)), root);
  const listing = await (await fetch(viewer.url + '/api/runs')).json();
  assert.equal(listing.rootStatus, 'ready');
  assert.equal(listing.root, root);
  assert.equal(listing.runs.length, 1);
  const id = listing.runs[0].id;
  assert.equal(id, '/harness/' + result.runId);
  const summary = await (await fetch(viewer.url + '/api/runs/' + encodeURIComponent(id))).json();
  assert.deepEqual(summary.outcome.result, {message: 'Result is discoverable'});
  const saved = await (await fetch(viewer.url + '/api/runs/' + encodeURIComponent(id) + '/files?path=project-run.json')).json();
  assert.equal(JSON.parse(saved.text).runId, result.runId);
  const denied = await fetch(viewer.url + '/api/runs/' + encodeURIComponent(id) + '/files?path=../private.txt');
  assert.equal(denied.status, 403);
});

test('explicit Trace roots win over positionals and shared defaults retain the normal home fallback', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-trace-explicit-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const chosen = join(directory, 'chosen');
  const ignored = join(directory, 'positional');
  const viewer = await runTraceCommand(['--root', chosen, ignored, '--port', '0']);
  t.after(() => viewer.close());
  assert.equal(viewer.root, chosen);
  assert.equal((await (await fetch(viewer.url + '/api/runs')).json()).rootStatus, 'missing');
  assert.equal(defaultRunRoot({}, directory), join(directory, '.local', 'state', 'anyswarm', 'runs'));
  assert.equal(defaultRunRoot({XDG_STATE_HOME: ''}, directory), join(directory, '.local', 'state', 'anyswarm', 'runs'));
  await assert.rejects(runTraceCommand(['--root', '', '--port', '0']), /root.*empty/);
});

test('Trace distinguishes a non-directory or unreadable root from an empty directory', {
  skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'Permission checks require a non-root POSIX user' : false,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-trace-permissions-'));
  t.after(async () => { await chmod(directory, 0o700); await rm(directory, {recursive: true, force: true}); });
  const file = join(directory, 'not-a-directory');
  await writeFile(file, 'not a run root');
  await assert.rejects(startTraceServer({root: file, port: 0}), /Trace root must be a directory/);
  const viewer = await startTraceServer({root: directory, port: 0});
  t.after(() => viewer.close());
  assert.equal((await fetch(viewer.url + '/api/runs')).status, 200);
  await chmod(directory, 0o000);
  const response = await fetch(viewer.url + '/api/runs');
  assert.equal(response.status, 403);
  const failure = await response.json();
  assert.match(failure.error, /Cannot read the Trace root/);
  assert.equal(Object.hasOwn(failure, 'runs'), false);
  await chmod(directory, 0o700);
  assert.deepEqual((await (await fetch(viewer.url + '/api/runs')).json()).runs, []);
});
