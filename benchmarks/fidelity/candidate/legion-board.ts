import {
  TeamBoard,
  validatePost,
  type Post,
} from '../../../examples/swarm-program/expressiveness/reference/legion/board.js';
import { names } from './legion-seats.js';
import type { Packet, Sample } from '../model.js';

type Action = {
  name: string;
  actor: string;
  op: string;
  args: { channel?: string; text?: string; unread?: boolean; reply_to?: string };
  at?: number;
  observe?: boolean;
};
const message = (m: Post) => ({ id: m.id, author: m.sender.external_id, text: m.body, replyTo: m.reply_to });
export function page(result: { messages: (Post | string)[]; next_cursor: number; has_more: boolean }) {
  return {
    messages: result.messages.map((m) => (typeof m === 'string' ? m : message(m))),
    next: result.next_cursor,
    more: result.has_more,
  };
}

export async function boardProbe(packet: Packet): Promise<Sample> {
  if (packet.vector === 'waitingArrival') {
    const { reader, writer, peer, text, timeout, emptyTimeout } = packet.input as {
      reader: string;
      writer: string;
      peer: string;
      text: string;
      timeout: number;
      emptyTimeout: number;
    };
    const board = new TeamBoard(names);
    let settled = false;
    const waiting = board.wait(reader, { unread: true, timeout }).then((r) => {
      settled = true;
      return page(r);
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const pendingBeforePost = !settled;
    const post = message(board.post(writer, { text }, 0));
    const returned = await waiting;
    const sameMemberRead = page(board.read(reader, { unread: true }));
    const independentMemberRead = page(board.read(peer, { unread: true }));
    const before = performance.now();
    const empty = page(await board.wait(reader, { unread: true, timeout: emptyTimeout }));
    const elapsedMs = performance.now() - before;
    const value = {
      pendingBeforePost,
      post,
      returned,
      sameMemberRead,
      independentMemberRead,
      emptyTimeout: empty,
    };
    return {
      events: [{ key: 'waitArrival', value }],
      raw: { elapsedMs, posts: board.entries(), returned },
      ...(elapsedMs + 5 < emptyTimeout * 1000 && { failed: 'Pending wait returned too early' }),
    };
  }
  if (packet.input.probes) {
    const responses = (
      packet.input.probes as {
        name: string;
        length?: number;
        char?: string;
        text?: string;
        now?: number;
        last?: number;
        posts?: number;
      }[]
    ).map((p) => {
      const text = p.text ?? (p.char ?? 'x').repeat(p.length ?? 1);
      let outcome = 'accepted';
      try {
        validatePost(text, (p.now ?? 0) * 1000, {
          count: p.posts ?? 0,
          last: p.last === undefined ? undefined : p.last * 1000,
        });
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        outcome = e.message;
      }
      return { name: p.name, characters: [...text].length, bytes: Buffer.byteLength(text), outcome };
    });
    return { events: [{ key: 'contentAndRate', value: responses }], raw: { responses } };
  }
  const notices: unknown[] = [],
    reads: unknown[] = [],
    routes: unknown[] = [],
    quota: unknown[] = [],
    calls: unknown[] = [];
  const board = new TeamBoard(
    names,
    (actor, value) => notices.push({ actor, ...value }),
    packet.id === 'L06' ? ['general', 'other'] : undefined,
  );
  let storedCount = 0;
  for (const [i, action] of (packet.input.actions as Action[]).entries()) {
    const { actor, op, args } = action;
    const at = action.at === undefined ? i * 6000 : action.at * 1000;
    let outcome = 'accepted';
    let result: unknown;
    const before = notices.length;
    try {
      if (op === 'create_channel') board.createChannel();
      else if (op === 'post') {
        const reply_to = args.reply_to ? Number(args.reply_to.split('-')[1]) : undefined;
        const post = board.post(actor, { text: args.text!, channel: args.channel, reply_to }, at);
        routes.push({ message: post.id, notices: notices.slice(before) });
        result = message(post);
      } else if (op === 'read' || op === 'wait') {
        result = page(op === 'read' ? board.read(actor, args) : await board.wait(actor, args));
      } else throw Error('Unexpected Board operation');
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      outcome = e.message;
    }
    reads.push({ actor, operation: op, result });
    calls.push({ action, result, outcome });
    if (action.observe !== false)
      quota.push({ name: action.name, actor, outcome, committedPosts: board.count(actor) });
    if (actor === names[0]) storedCount = board.count(actor);
  }
  return {
    events:
      packet.id === 'L06'
        ? [{ key: 'readWaitHistory', value: reads }]
        : packet.id === 'L08'
          ? [{ key: 'routedNotifications', value: routes }]
          : [
              { key: 'proxyOutcomes', value: quota },
              { key: 'storedCount', value: storedCount },
            ],
    raw: { calls, notices, posts: board.entries() },
  };
}
