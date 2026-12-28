import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TeamLoop } from '../../../examples/swarm-program/expressiveness/reference/legion/loop.js';

test('idle is measured from dispatch, and observing a channel does not wake the recipient', () => {
  const loop = new TeamLoop(['red', 'green']);
  const [first] = loop.tick(850);
  loop.delivered(first, 900);
  loop.complete(first);
  loop.notice('red', { kind: 'channel', message: 3, from: 'green', thread: 3 }, 100_850);
  assert.deepEqual(loop.tick(1_200_849), []);
  const [second] = loop.tick(1_200_850);
  assert.equal(second.agent, 'red');
  assert.equal(second.round, 2);
  assert.deepEqual(second.messages, [3]);
  loop.delivered(second, 1_200_900);
  loop.complete(first);
  assert.deepEqual(loop.tick(2_400_850), []);
});

test('coalesced wake respects the min gap and never increments the regular round', () => {
  const loop = new TeamLoop(['red', 'green']);
  const [first] = loop.tick(0);
  loop.delivered(first, 0);
  loop.complete(first);
  const notify = (message: number, at: number) =>
    loop.notice('red', { kind: 'mention', message, from: 'green', thread: 1 }, at);
  notify(2, 100_000);
  notify(3, 101_000);
  assert.deepEqual(loop.tick(102_000), []);
  const [wake] = loop.tick(103_000);
  assert.equal(wake.round, 1);
  assert.deepEqual(wake.messages, [2, 3]);
  loop.delivered(wake, 103_000);
  loop.complete(wake);
  notify(4, 108_000);
  assert.deepEqual(loop.tick(122_999), []);
  assert.deepEqual(loop.tick(123_000)[0].messages, [4]);
});

test('work clock starts at first actual turn and final delivery times out independently', () => {
  const loop = new TeamLoop(['red', 'green']);
  const [first, other] = loop.tick(0);
  loop.delivered(first, 600_000);
  loop.delivered(other, 600_000);
  loop.complete(first);
  assert.equal(loop.tick(7_200_000)[0].phase, 'loop');
  loop.state('red', 'stuck', 7_765_000);
  const [final] = loop.tick(7_800_000);
  assert.equal(final.phase, 'final');
  loop.delivered(final, 7_800_000);
  loop.complete(first);
  assert.equal(loop.status().final_done, 0);
  const stopped = loop.tick(9_000_000);
  assert.ok(stopped.some((c) => c.agent === 'red' && c.kind === 'stop'));
  assert.equal(loop.status().agents.red.final, 'skipped');
});

import { TeamBoard } from '../../../examples/swarm-program/expressiveness/reference/legion/board.js';
test('waiting resumes in the same call, only the waiting member advances, and mentions win', async () => {
  const board = new TeamBoard(['red', 'green', 'blue', 'purple']);
  const reader = board.wait('green', { unread: true, timeout: 5 });
  const first = board.post('red', { text: 'initial' }, 0);
  assert.equal((await reader).messages[0].id, first.id);
  assert.equal(board.read('green', { unread: true }).messages.length, 0);
  assert.equal(board.read('blue', { unread: true }).messages.length, 1);
  board.post('green', { text: 'hello', reply_to: first.id }, 1000);
  const reply = board.post('purple', { text: '@green inspect this', reply_to: first.id }, 1500);
  assert.deepEqual(
    board.routes(reply).map((n) => [n.actor, n.kind]),
    [
      ['red', 'thread'],
      ['green', 'mention'],
    ],
  );
  assert.throws(() => board.post('red', { text: 'early' }, 4999), /min_post_gap/);
  board.post('red', { text: 'x'.repeat(4000) }, 5000);
  assert.throws(() => board.post('red', { text: '色'.repeat(4001) }, 11000), /max_len/);
  assert.equal(board.read('red', {}).messages.length, 4);
});

test('the native Board can explicitly start a thread and still rejects an unknown numeric parent', async () => {
  const { teamTools } = await import(
    '../../../examples/swarm-program/expressiveness/reference/legion/team.js'
  );
  const tool = teamTools.find((t) => t.name === 'message_board_post')!;
  const schema = tool.inputSchema as { properties: { reply_to: { type: string[] } } };
  assert.deepEqual(schema.properties.reply_to.type, ['integer', 'null']);
  const board = new TeamBoard(['red', 'green']);
  assert.throws(() => board.post('red', { text: 'bad', reply_to: 0 }, 0), /missing_parent/);
  const root = board.post('red', { text: 'new thread', channel: 'general', reply_to: null }, 0);
  assert.equal(root.reply_to, null);
  const reply = board.post('green', { text: 'reply', reply_to: root.id }, 1000);
  assert.equal(reply.reply_to, root.id);
});

test('unread tools ignore an explicit after cursor and commit only the returned page', () => {
  const board = new TeamBoard(['red', 'blue']);
  board.post('red', { text: 'first' }, 0);
  board.post('red', { text: 'second' }, 5000);
  assert.deepEqual(
    board.read('blue', { unread: true, after: 2 }).messages.map((m) => m.id),
    [1, 2],
  );
  assert.deepEqual(board.read('blue', { unread: true }).messages, []);
  assert.deepEqual(
    board.read('blue', { after: 0 }).messages.map((m) => m.id),
    [1, 2],
  );
  assert.throws(() => board.read('blue', { limit: 101 }), /invalid_page/);
});

test('compact history and activity cursors use the upstream tool contracts', async () => {
  const board = new TeamBoard(['red', 'blue']);
  board.post('red', { text: 'first' }, 0);
  board.post('blue', { text: 'reply', reply_to: 1 }, 5000);
  assert.deepEqual(board.read('red', { compact: true }).messages, [
    '#1 red (you): first',
    '#2 blue (reply to #1): reply',
  ]);
  const activity = await board.wait('blue', { timeout: 0 });
  assert.deepEqual(
    activity.messages.map((m) => m.id),
    [1],
  );
  assert.equal(activity.next_cursor, 2);
  assert.deepEqual((await board.wait('blue', { cursor: 2, timeout: 0 })).messages, []);
  assert.deepEqual(
    (await board.wait('blue', { cursor: 0, timeout: 0 })).messages.map((m) => m.id),
    [1],
  );
  await assert.rejects(board.wait('blue', { unread: true, timeout: 26 }), /invalid_timeout/);
  assert.deepEqual(
    (await board.wait('blue', { unread: true, timeout: 25 })).messages.map((m) => m.id),
    [1, 2],
  );
  assert.deepEqual(board.read('blue', { unread: true }).messages, []);
});
