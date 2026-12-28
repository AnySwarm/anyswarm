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
