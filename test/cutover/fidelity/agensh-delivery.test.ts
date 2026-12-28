import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EventInbox,
  groupBatch,
} from '../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
test('kickoff takes precedence and receiver failure leaves backlog untouched', async () => {
  const work = await mkdtemp(join(tmpdir(), 'agensh-inbox-'));
  const inbox = new EventInbox(join(work, 'events.sqlite'));
  try {
    inbox.push({ id: 'group', kind: 'post', text: 'hello' });
    inbox.push({ id: 'kickoff', kind: 'dm', text: 'start', kickoff: true });
    const batches: string[][] = [];
    await inbox.deliver(async (events) => {
      batches.push(events.map((e) => e.id));
      throw Error('unavailable');
    }, true);
    assert.deepEqual(batches, [['kickoff']]);
    assert.deepEqual(inbox.states(), [
      { event: 'group', state: 'pending', attempts: 0 },
      { event: 'kickoff', state: 'failed', attempts: 1 },
    ]);
  } finally {
    inbox.close();
    await rm(work, { recursive: true, force: true });
  }
});
test('large group batch keeps all full texts on disk and advertises only recent messages inline', async () => {
  const work = await mkdtemp(join(tmpdir(), 'agensh-group-'));
  try {
    const messages = Array.from({ length: 33 }, (_, i) => ({
      id: String(i + 1),
      kind: 'post',
      text: i === 0 ? 'hello @worker2 and @worker20' : 'message-' + (i + 1),
    }));
    const result = await groupBatch(messages, work, 'worker2');
    assert.deepEqual(
      result.inline.map((e) => Number(e.id)),
      Array.from({ length: 32 }, (_, i) => i + 2),
    );
    assert.equal(result.mentions, 1);
    assert.equal((await readFile(result.path!, 'utf8')).trim().split('\n').length, 33);
    assert.equal((await stat(result.path!)).mode & 0o777, 0o644);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
test('a failed kickoff retries at one second and missing kickoff waits the original five minutes', async () => {
  const work = await mkdtemp(join(tmpdir(), 'agensh-retry-'));
  let now = 0;
  const inbox = new EventInbox(join(work, 'events.sqlite'), () => now),
    batches: string[][] = [];
  try {
    inbox.push({ id: 'group', kind: 'post', text: 'queued' });
    const receive = async (events: Parameters<Parameters<EventInbox['deliver']>[0]>[0]) => {
      batches.push(events.map((e) => e.id));
      if (batches.length === 1) throw Error('transient');
    };
    now = 299999;
    await inbox.deliver(receive);
    assert.deepEqual(batches, []);
    inbox.push({ id: 'kickoff', kind: 'dm', text: 'begin', kickoff: true });
    await inbox.deliver(receive);
    now = 300998;
    await inbox.deliver(receive);
    assert.deepEqual(batches, [['kickoff']]);
    now = 300999;
    await inbox.deliver(receive);
    await inbox.deliver(receive);
    assert.deepEqual(batches, [['kickoff'], ['kickoff'], ['group']]);
  } finally {
    inbox.close();
    await rm(work, { recursive: true, force: true });
  }
});

test('the advertised group history lives inside the recipient project with private permissions', async () => {
  const { groupHistoryInput } = await import(
    '../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js'
  );
  const { spawnSync } = await import('node:child_process');
  const work = await mkdtemp(join(tmpdir(), 'agensh-history-worker-'));
  const reference = '.agensh-group-history/group-messages-aabbcc.jsonl';
  // Larger than a Linux per-argument/env-string limit: data must use stdin.
  const body = JSON.stringify({ id: '1', text: 'private-message-value' + 'x'.repeat(256 * 1024) }) + '\n';
  try {
    const command = groupHistoryInput(
      {
        command: process.execPath,
        args: [
          '-e',
          `const f=require('node:fs');console.log(f.readFileSync(process.argv[1],'utf8'));console.log((f.statSync(process.argv[1]).mode&511).toString(8))`,
          reference,
        ],
      },
      [{ reference, body }],
      'original input',
      process.execPath,
    );
    const result = spawnSync(command.command.command, [...(command.command.args ?? [])], {
      cwd: work,
      env: { ...process.env, ...command.command.env },
      input: command.input + '\n',
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /private-message-value/);
    assert.match(result.stdout, /600/);
    assert.equal(
      command.command.args!.some((arg) => arg.includes('private-message-value')),
      false,
    );
    assert.throws(() =>
      groupHistoryInput({ command: 'node' }, [{ reference: '../other', body }], 'input', process.execPath),
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
