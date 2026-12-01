import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from './store.mjs';

test('a scheduled event keeps its receipt after the application reopens', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'swarm-check-'));
  try {
    const event = { id: 'reminder-a', session: 'docs', text: 'Review the draft', due: 6000 };
    let store = openStore(join(directory, 'state.db'));
    assert.equal(store.submit(event).status, 'scheduled');
    assert.equal(store.next(5999), undefined);
    store.close();

    store = openStore(join(directory, 'state.db'));
    assert.deepEqual(store.submit(event), { id: event.id, status: 'scheduled', duplicate: true });
    assert.throws(() => store.submit({ ...event, text: 'Different reminder' }), /conflict/i);
    assert.equal(store.next(6000).id, event.id);
    store.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

import { startDaemon } from './daemon.mjs';
import { setTimeout as delay } from 'node:timers/promises';

test('two workers run concurrently, a third waits, and the same conversation reuses its worker', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'swarm-daemon-'));
  const file = 'guide.md';
  await writeFile(join(directory, file), 'original');
  let counter = 0;
  const open = new Map();
  const active = new Map();
  const calls = [];
  const execution = {
    async open({ role, session, onRuntime, initial }) {
      const runtimeId = 'runtime-' + ++counter;
      onRuntime({ runtimeId });
      open.set(runtimeId, session);
      let contents = initial;
      return {
        runtimeId, agentId: runtimeId + '-agent',
        async route(event, result) {
          if (!event.path || result) return { action: 'reply', text: result?.summary ?? event.text };
          return { action: 'work', text: event.text };
        },
        async work(event) {
          calls.push({ id: event.id, runtimeId });
          await new Promise(resolve => active.set(event.id, () => { active.delete(event.id); resolve(); }));
          contents = Buffer.from(event.text + '\n' + contents);
          return { bytes: contents, summary: event.text, inputId: event.id };
        },
        async close() { open.delete(runtimeId); return { cleanup: 'complete' }; },
      };
    },
  };
  const daemon = await startDaemon({ directory, project: directory, files: [file], execution });
  async function until(condition) {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await delay(10);
    }
    assert.fail(JSON.stringify(daemon.status()));
  }
  try {
    await daemon.submit({ id: 'a1', session: 'a', path: file, text: 'one' });
    await daemon.submit({ id: 'b1', session: 'b', path: file, text: 'two' });
    await until(() => active.size === 2);
    await daemon.submit({ id: 'a2', session: 'a', path: file, text: 'follow-up' });
    await daemon.submit({ id: 'c1', session: 'c', path: file, text: 'three' });
    await until(() => daemon.status('c1').status === 'ready');
    assert.equal(daemon.status('a2').status, 'queued');
    active.get('a1')();
    await until(() => active.has('c1') || active.has('a2'));
    for (let i = 0; i < 100 && daemon.status('a2').status !== 'delivered'; i++) {
      for (const complete of active.values()) complete();
      await delay(10);
    }
    assert.equal(daemon.status('a2').status, 'delivered');
    await until(() => daemon.status('c1').status === 'delivered');
    assert.equal(daemon.status('a1').reply.result.summary, 'one');
    assert.equal(await readFile(daemon.status('a2').result.artifact.path, 'utf8'), 'follow-up\none\noriginal');
    await daemon.submit({ id: 'a3', session: 'a', path: file, text: 'same worker' });
    await until(() => active.has('a3'));
    active.get('a3')();
    await until(() => daemon.status('a3').status === 'delivered');
    assert.equal(calls.find(call => call.id === 'a2').runtimeId, calls.find(call => call.id === 'a3').runtimeId);
    assert.notEqual(calls.find(call => call.id === 'b1').runtimeId, calls.find(call => call.id === 'a1').runtimeId);
    assert.ok(open.size <= 3);
  } finally {
    for (const complete of active.values()) complete();
    const result = await daemon.stop();
    assert.equal(result.cleanup, 'complete');
    await rm(directory, { recursive: true, force: true });
  }
});

test('a failed reply delivery and a scheduled reminder finish after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'swarm-restart-'));
  const calls = [];
  let count = 0;
  const execution = {
    async open({ onRuntime }) {
      const runtimeId = 'router-' + ++count;
      onRuntime({ runtimeId });
      return {
        runtimeId,
        async route(event, _, candidates) {
          calls.push({ id: event.id, candidates });
          return { action: 'wait', text: 'Please confirm: ' + event.text };
        },
        async close() { return { cleanup: 'complete' }; },
      };
    },
  };
  const start = () => startDaemon({ directory, project: directory, files: [], execution });
  async function until(check) {
    for (let i = 0; i < 200; i++) {
      if (check()) return;
      await delay(10);
    }
    assert.fail(JSON.stringify(daemon.status()));
  }
  let daemon = await start();
  try {
    const replyFile = join(directory, 'replies', 'reply.json');
    await daemon.submit({ id: 'timer', session: 'timers', text: 'check results', due: Date.now() + 180 });
    await writeFile(replyFile, 'deliberate collision');
    await daemon.submit({ id: 'reply', session: 'notes', text: 'publish' });
    await until(() => daemon.status().daemon === 'failed');
    assert.equal(daemon.status('reply').status, 'sending');
    await daemon.stop();
    await rm(replyFile);

    daemon = await start();
    await until(() => daemon.status('timer').status === 'delivered');
    assert.equal(daemon.status('reply').status, 'delivered');
    assert.equal(JSON.parse(await readFile(replyFile, 'utf8')).id, 'reply');
    assert.deepEqual(calls.map(call => call.id), ['reply', 'timer']);
    assert.equal(daemon.status().sessions.find(s => s.id === 'timers').waitingForInput, true);
  } finally {
    await daemon.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('the Router can choose an existing session for an unaddressed event', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'swarm-auto-'));
  const file = 'guide.md';
  await writeFile(join(directory, file), 'base');
  let counter = 0;
  const execution = {
    async open({ onRuntime, initial }) {
      const runtimeId = 'r-' + ++counter;
      onRuntime({ runtimeId });
      return {
        runtimeId, agentId: runtimeId,
        async route(event, result, candidates) {
          if (result) return { action: 'reply', text: result.summary };
          if (event.id === 'auto') {
            assert.equal(candidates[0].id, 'docs');
            return { action: 'work', session: 'docs', text: 'add paragraph' };
          }
          return { action: 'reply', text: 'registered' };
        },
        async work() {
          return { bytes: Buffer.concat([initial, Buffer.from(' ink')]), summary: 'paragraph added' };
        },
        async close() { return { cleanup: 'complete' }; },
      };
    },
  };
  const daemon = await startDaemon({ directory, project: directory, files: [file], execution });
  async function delivered(id) {
    for (let i = 0; i < 100; i++) {
      const status = daemon.status(id);
      if (status.status === 'delivered') return status;
      await delay(10);
    }
    assert.fail(JSON.stringify(daemon.status(id)));
  }
  try {
    await daemon.submit({ id: 'register', session: 'docs', path: file, text: 'remember this guide' });
    await delivered('register');
    await daemon.submit({ id: 'auto', text: 'add the agreed paragraph to the guide' });
    const event = await delivered('auto');
    assert.equal(event.session, 'docs');
    assert.equal(await readFile(event.result.artifact.path, 'utf8'), 'base ink');
    await assert.rejects(() => daemon.submit({ id: 'bad', session: 'docs', path: 'private.md', text: 'read' }), /scope/);
    assert.equal((await daemon.submit({ id: 'auto', text: 'add the agreed paragraph to the guide' })).duplicate, true);
  } finally {
    await daemon.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a queued follow-up cannot use a prior artifact after its path is revoked', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'swarm-revoked-'));
  const path = 'guide.md';
  await writeFile(join(directory, path), 'original');
  let works = 0;
  let count = 0;
  const execution = {
    async open({ role, onRuntime }) {
      const runtimeId = role + ++count;
      onRuntime({ runtimeId });
      return {
        runtimeId, agentId: runtimeId,
        async route(event, result) {
          return result ? { action: 'reply', text: result.summary } : { action: 'work', text: event.text };
        },
        async work() {
          works++;
          return { bytes: Buffer.from('approved edit'), summary: 'edited' };
        },
        async close() { return { cleanup: 'complete' }; },
      };
    },
  };
  const start = files => startDaemon({ directory, project: directory, files, execution });
  let daemon = await start([path]);
  async function status(id, expected) {
    for (let i = 0; i < 100; i++) {
      const value = daemon.status(id);
      if (value.status === expected) return value;
      await delay(10);
    }
    assert.fail(JSON.stringify(daemon.status(id)));
  }
  try {
    await daemon.submit({ id: 'original', session: 'docs', path, text: 'make the original edit' });
    await status('original', 'delivered');
    await daemon.submit({ id: 'revoked', session: 'docs', path, text: 'make another edit', due: Date.now() + 120 });
    await daemon.stop();

    daemon = await start([]);
    const denied = await status('revoked', 'failed');
    assert.match(denied.result.reason, /outside the allowed Markdown scope/);
    assert.equal(works, 1);
  } finally {
    await daemon.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
