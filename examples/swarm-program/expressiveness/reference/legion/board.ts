import type { Alert } from './loop.js';
import { randomUUID } from 'node:crypto';

export type Post = {
  id: number;
  channel_id: number;
  seq: number;
  sender: { id: number; external_id: string; identity_type: string; display_name: string; role: string };
  body: string;
  reply_to: number | null;
  thread_id: number | null;
  created_at: number;
  request_id: string;
  edited_at: null;
  attachments: string[];
  mentions: string[];
  reactions: string[];
  history: boolean;
  imported_from: null;
};
type Quota = { count: number; last?: number };
type Channel = { id: number; messages: Post[]; read: Map<string, number>; waiting: Set<() => void> };
export type Read = {
  channel?: string;
  unread?: boolean;
  after?: number;
  limit?: number;
  timeout?: number;
  compact?: boolean;
  cursor?: number | null;
};
export type BoardPage<T = Post> = { messages: T[]; next_cursor: number; has_more: boolean };
export type ActivityPost = Post & {
  channel: { id: number; name: string; kind: 'public' };
  reason: 'mention' | 'reply' | 'channel';
  unread: boolean;
};
export class BoardRefusal extends Error {}

export const postRules = { maxLength: 4000, maxPosts: 200, gapMs: 5000, maxChannels: 1 };

export function validatePost(text: string, at: number, { count, last }: Quota) {
  if (!text.trim()) throw new BoardRefusal('empty');
  if ([...text].length > postRules.maxLength) throw new BoardRefusal('max_len');
  if (count >= postRules.maxPosts) throw new BoardRefusal('max_posts');
  if (last !== undefined && at - last < postRules.gapMs) throw new BoardRefusal('min_post_gap');
}

/** Run-local application state. Authorization comes from the attached adapter.
 * This object supplies the actor name from its binding, never from tool input. */
export class TeamBoard {
  readonly #names: readonly string[];
  readonly #channels = new Map<string, Channel>();
  readonly #quota = new Map<string, Quota>();
  readonly #posts: Post[] = [];
  readonly #notify: (recipient: string, alert: Alert, at: number) => void;

  constructor(names: readonly string[], notify: TeamBoardNotification = () => {}, channels = ['general']) {
    this.#names = [...names];
    this.#notify = notify;
    for (const name of channels)
      this.#channels.set(name, {
        id: this.#channels.size + 1,
        messages: [],
        read: new Map(),
        waiting: new Set(),
      });
  }

  #channel(actor: string, channel = 'general') {
    const target = this.#channels.get(channel);
    if (!this.#names.includes(actor)) throw new BoardRefusal('unknown_member');
    if (!target) throw new BoardRefusal('unknown_channel');
    return target;
  }

  post(actor: string, input: { text: string; reply_to?: number | null; channel?: string }, at: number) {
    const channel = this.#channel(actor, input.channel);
    const quota = this.#quota.get(actor) ?? { count: 0 };
    validatePost(input.text, at, quota);
    const parent = input.reply_to == null ? undefined : channel.messages.find((m) => m.id === input.reply_to);
    if (input.reply_to != null && !parent) throw new BoardRefusal('missing_parent');
    const names = new Set([...input.text.matchAll(/(?:^|[^\w@])@([a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
    const message: Post = {
      id: this.#posts.length + 1,
      seq: channel.messages.length + 1,
      channel_id: channel.id,
      body: input.text,
      sender: {
        id: this.#names.indexOf(actor) + 1,
        external_id: actor,
        display_name: actor,
        identity_type: 'agent',
        role: 'member',
      },
      reply_to: parent?.id ?? null,
      thread_id: parent?.thread_id ?? parent?.id ?? null,
      request_id: randomUUID(),
      created_at: at / 1000,
      edited_at: null,
      attachments: [],
      mentions: this.#names.filter((name) => names.has(name)),
      reactions: [],
      history: false,
      imported_from: null,
    };
    this.#posts.push(message);
    channel.messages.push(message);
    this.#quota.set(actor, { count: quota.count + 1, last: at });
    for (const { actor: receiver, ...notice } of this.routes(message)) this.#notify(receiver, notice, at);
    for (const release of channel.waiting) release();
    return structuredClone(message);
  }

  routes(message: Post) {
    const thread = message.thread_id ?? message.id;
    const participants = new Set(
      this.#posts
        .filter((m) => m.id < message.id && (m.thread_id ?? m.id) === thread)
        .map((m) => m.sender.external_id),
    );
    const from = message.sender.external_id;
    const notices: Array<Alert & { actor: string }> = [];
    for (const actor of this.#names) {
      if (actor === from) continue;
      const kind = message.mentions.includes(actor)
        ? 'mention'
        : participants.has(actor)
          ? 'thread'
          : message.thread_id === null
            ? 'channel'
            : undefined;
      if (kind) notices.push({ actor, kind, message: message.id, thread, from });
    }
    return notices;
  }

  #format(actor: string, page: BoardPage, compact = false): BoardPage<Post | string> {
    if (!compact) return page;
    return {
      ...page,
      messages: page.messages.map(
        (m) =>
          `#${m.id} ${m.sender.external_id || m.sender.display_name}${m.sender.external_id === actor ? ' (you)' : ''}${m.reply_to ? ' (reply to #' + m.reply_to + ')' : ''}: ${m.body}`,
      ),
    };
  }

  read(actor: string, input: Read & { compact: true }): BoardPage<string>;
  read(actor: string, input: Read & { compact?: false }): BoardPage;
  read(actor: string, input: Read): BoardPage<Post | string>;
  read(actor: string, input: Read): BoardPage<Post | string> {
    const channel = this.#channel(actor, input.channel);
    const start = input.unread ? (channel.read.get(actor) ?? 0) : (input.after ?? 0);
    const limit = input.limit ?? 50;
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new BoardRefusal('invalid_page');
    const messages = channel.messages.slice(start, start + limit);
    const next = messages.at(-1)?.seq ?? start;
    const page = this.#format(
      actor,
      { messages: structuredClone(messages), next_cursor: next, has_more: next < channel.messages.length },
      input.compact,
    );
    // Formatting must succeed before advancing the caller's unread place.
    if (input.unread && messages.length) channel.read.set(actor, next);
    return page;
  }

  #activity(actor: string, cursor: number | null | undefined): BoardPage<ActivityPost> {
    this.#channel(actor);
    if (cursor != null && (!Number.isSafeInteger(cursor) || cursor < 0))
      throw new BoardRefusal('invalid_cursor');
    const through = this.#posts.at(-1)?.id ?? 0;
    const posts = this.#posts.filter((m) => m.sender.external_id !== actor && m.id > (cursor ?? 0));
    if (cursor == null) posts.reverse();
    const messages = posts.slice(0, 100).map((m) => {
      const [name, channel] = [...this.#channels].find(([, value]) => value.id === m.channel_id)!;
      const participates =
        m.thread_id !== null &&
        this.#posts.some((p) => p.sender.external_id === actor && (p.thread_id ?? p.id) === m.thread_id);
      return {
        ...structuredClone(m),
        channel: { id: channel.id, name, kind: 'public' as const },
        reason: m.mentions.includes(actor)
          ? ('mention' as const)
          : participates
            ? ('reply' as const)
            : ('channel' as const),
        unread: true,
      };
    });
    const has_more = posts.length > messages.length;
    return {
      messages,
      next_cursor: cursor == null ? through : has_more ? messages.at(-1)!.id : Math.max(cursor, through),
      has_more,
    };
  }

  wait(
    actor: string,
    input: Read & { unread: true; compact: true },
    signal?: AbortSignal,
  ): Promise<BoardPage<string>>;
  wait(actor: string, input: Read & { compact?: false }, signal?: AbortSignal): Promise<BoardPage>;
  wait(actor: string, input: Read, signal?: AbortSignal): Promise<BoardPage<Post | string>>;
  async wait(actor: string, input: Read, signal?: AbortSignal): Promise<BoardPage<Post | string>> {
    const seconds = input.timeout ?? 25;
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 25) throw new BoardRefusal('invalid_timeout');
    const current = () =>
      input.unread
        ? this.read(actor, { channel: input.channel, unread: true, compact: input.compact, limit: 100 })
        : this.#activity(actor, input.cursor);
    const page = current();
    // Without an activity cursor, upstream returns the newest page immediately.
    if (page.messages.length || seconds === 0 || (!input.unread && input.cursor == null)) return page;
    signal?.throwIfAborted();
    const channels = input.unread ? [this.#channel(actor, input.channel)] : [...this.#channels.values()];
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        for (const channel of channels) channel.waiting.delete(finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, seconds * 1000);
      for (const channel of channels) channel.waiting.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
    signal?.throwIfAborted();
    return current();
  }

  get size() {
    return this.#posts.length;
  }
  entries() {
    return structuredClone(this.#posts);
  }
  count(actor: string) {
    return this.#quota.get(actor)?.count ?? 0;
  }
  createChannel(): never {
    throw new BoardRefusal('max_channels');
  }
}
type TeamBoardNotification = (recipient: string, alert: Alert, at: number) => void;
