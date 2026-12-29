import { invalid, object } from '../../common.js';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Agent, Json } from '@anyswarm/core/build';
import type { AttachedMedium } from '@anyswarm/core/adapters';
import type { ExecutionEnvironment, SessionCommand, SessionTool } from '@anyswarm/core/sessions';
import { ContextBoard, type BoardMember } from './board.js';
import { NoticeBroker, noticeEnvironment } from './notices.js';
import { EventInbox, groupBatch, groupHistoryInput, type GroupHistoryFile } from './delivery.js';
import { IdentityDirectory, api, type Identity } from './platform.js';
import { subscribeMessages } from './mattermost.js';
import { SkillPolicy } from './control.js';
import { autonomousProgram, type Generation, type SeatState } from './autonomous.js';
import {
  workingRules,
  publishNudge,
  idleNudge,
  landingNotice,
  finalNotice,
  renderRole,
  renderKickoff,
  type AgenshPrompts,
} from './instructions.js';
export type AgenshSystemOptions = {
  directory: string;
  identities: IdentityDirectory;
  slots: readonly string[];
  brief: string;
  prompts?: AgenshPrompts;
  profile?: string;
  now?: () => number;
  staggerMs?: number;
  tickMs?: number;
  freeze?: () => Promise<Json>;
  clientServices?: { gitea: string; mattermost: string };
  observe?: (event: Record<string, unknown>) => void;
};
/** Application-owned composition: real external identities, direct-message
 * listeners, durable Board/inboxes and the public Program lifecycle. */
export class AgenshSystem {
  readonly board: ContextBoard;
  readonly notices: NoticeBroker;
  readonly actors = new Map<string, BoardMember>();
  readonly generations = new Map<string, Identity>();
  readonly members = new Map<string, Identity>();
  readonly inboxes = new Map<string, EventInbox>();
  readonly policy = new SkillPolicy();
  readonly #subscriptions = new Map<string, Awaited<ReturnType<typeof subscribeMessages>>>();
  readonly #baselines = new Map<string, number>();
  readonly #turns = new Map<string, string>();
  readonly #groupBatches = new Map<
    string,
    { prompt: string; events: string[]; files: GroupHistoryFile[]; activation?: string }
  >();
  readonly #now: () => number;
  #phases = new Set<string>();
  constructor(readonly options: AgenshSystemOptions) {
    this.#now = options.now ?? Date.now;
    this.board = new ContextBoard(join(options.directory, 'board.sqlite'), this.#now);
    this.notices = new NoticeBroker(join(options.directory, 'notices.sqlite'), this.#now);
  }
  async open() {
    for (const slot of this.options.slots) {
      let identity = this.options.identities.current(slot);
      if (!identity) identity = await this.options.identities.provision(slot);
      if (identity.retired) throw Error('Cannot start a previously retired slot');
      await this.#attach(identity);
    }
    return this;
  }
  async #attach(identity: Identity) {
    this.generations.set(identity.username, identity);
    const inbox = new EventInbox(
      join(this.options.directory, 'inbox-' + identity.username + '.sqlite'),
      this.#now,
    );
    this.inboxes.set(identity.username, inbox);
    this.#baselines.set(identity.username, this.board.count);
    this.#subscriptions.set(
      identity.username,
      await subscribeMessages(this.options.identities.config.mattermost, identity.mmToken, (post) => {
        if (post.user_id === identity.mmId) return;
        const direct = post.channel_type === 'D';
        inbox.push({
          id: post.id,
          kind: direct ? 'dm' : 'post',
          text: post.message,
          channel: post.channel_id,
        });
        if (direct)
          this.notices.enqueue(identity.username, {
            id: post.id,
            kind: 'direct-message',
            text: post.message,
          });
        this.options.observe?.({
          kind: 'message.received',
          at: this.#now(),
          account: identity.username,
          post: post.id,
          direct,
        });
      }),
    );
  }
  #generation(identity: Identity): Generation {
    return {
      slot: identity.slot,
      account: identity.username,
      generation: identity.generation,
      profile: this.options.profile ?? 'member',
      kickoff: this.options.prompts
        ? renderKickoff(this.options.prompts, this.options.brief)
        : 'Your account is @' +
          identity.username +
          ' (slot ' +
          identity.slot +
          ', generation ' +
          identity.generation +
          ').\n' +
          workingRules +
          '\n\nTask brief:\n' +
          this.options.brief +
          '\n\nCurrent public context:\n' +
          this.board.snapshot(identity.username, true),
      ...(identity.admission ? { admittedAt: identity.admission.admittedAt } : {}),
    };
  }
  instructions(identity: Identity) {
    const prompts = this.options.prompts;
    if (!prompts) return undefined;
    return renderRole(prompts, {
      AGENT_NAME: identity.username,
      TEAM_WORKERS: String(this.options.slots.length),
      GITEA_ORG: this.options.identities.config.organization,
      TASK_CHANNEL_NAME: prompts.channelName,
      MCP_BOARD: '',
      MCP_GITEA: '',
      MCP_MATTERMOST: '',
      BENCHMARK_BRIEF: prompts.benchmark,
    });
  }
  async #systemMessage(identity: Identity, text: string) {
    const c = this.options.identities.config,
      admin = await api<{ id: string }>(
        c.mattermost,
        '/api/v4/users/me',
        'GET',
        undefined,
        c.mmAuthorization,
      ),
      dm = await api<{ id: string }>(
        c.mattermost,
        '/api/v4/channels/direct',
        'POST',
        [admin.value.id, identity.mmId],
        c.mmAuthorization,
      );
    await api(
      c.mattermost,
      '/api/v4/posts',
      'POST',
      { channel_id: dm.value.id, message: text },
      c.mmAuthorization,
    );
  }
  program() {
    return autonomousProgram({
      tools: this.tools(),
      clock: this.options.identities.clock,
      initial: this.options.slots.map((slot) => this.#generation(this.options.identities.current(slot)!)),
      now: this.#now,
      staggerMs: this.options.staggerMs,
      tickMs: this.options.tickMs,
      media: [
        {
          name: 'messages',
          adapter: 'messages',
          grants: [{ topic: 'private', ops: ['send', 'directory', 'inbox', 'post'] }],
        },
      ],
      onMember: (member, identity) => {
        const platform = this.generations.get(identity.account)!;
        this.members.set(member.id, platform);
        const turn = identity.slot + '.' + identity.generation + '.' + randomUUID();
        this.#turns.set(identity.account, turn);
        this.actors.set(member.id, { author: identity.slot, turn, viewer: identity.account });
        this.board.identity(identity.slot, turn, identity.account, identity.generation);
        this.policy.begin(identity.account, this.#now(), this.board.newest(identity.slot));
      },
      retired: async (identity) =>
        this.board
          .history()
          .some(
            (n) =>
              n.id > (this.#baselines.get(identity.account) ?? 0) &&
              n.thread_id === identity.slot &&
              n.type === 'RETIRE',
          ),
      replace: async (identity, request, now) => {
        const next = await this.options.identities.rotate(identity.slot, request, now);
        this.#subscriptions.get(identity.account)?.close();
        if (next.retired) return;
        await this.#attach(next);
        return this.#generation(next);
      },
      dispatch: async (identity, deliver, member) => {
        const inbox = this.inboxes.get(identity.account)!;
        await inbox.deliver(
          async (events) => {
            const batch = await groupBatch(
              events,
              join(this.options.directory, 'group-history', identity.account),
              identity.account,
            );
            const files: GroupHistoryFile[] =
              batch.path && batch.reference
                ? [{ reference: batch.reference, body: await readFile(batch.path, 'utf8') }]
                : [];
            const history = batch.reference
              ? '\nFull group history: ' + batch.reference + '; earlier mentions: ' + batch.mentions
              : '';
            const prompt =
              batch.inline.map((event) => event.text).join('\n') +
              history +
              '\n\n' +
              this.board.snapshot(identity.account);
            const pending: { prompt: string; events: string[]; files: GroupHistoryFile[]; activation?: string } =
              { prompt, events: events.map((event) => event.id), files };
            this.#groupBatches.set(identity.account, pending);
            try {
              await deliver(prompt, {
                id: 'agensh-' + identity.account + '-' + pending.events.join(','),
                recipient: member,
                reserve: (turn) => {
                  pending.activation = turn.id;
                  inbox.reserve(pending.events);
                },
                refused: (turn) => {
                  if (pending.activation !== turn.id) return;
                  inbox.refused(pending.events);
                  if (this.#groupBatches.get(identity.account) === pending)
                    this.#groupBatches.delete(identity.account);
                },
                settled() {}, // Native recipient evidence owns consumption.
              });
            } catch (error) {
              if (this.#groupBatches.get(identity.account) === pending)
                this.#groupBatches.delete(identity.account);
              throw error;
            }
          },
          true,
          { confirmation: 'recipient' },
        );
      },
      settled: async (identity, failed) => {
        const inbox = this.inboxes.get(identity.account)!;
        if (
          this.policy.ended(
            identity.account,
            this.board.newest(identity.slot),
            failed ? 'failed' : 'end_turn',
            false,
            inbox.states().filter((row) => row.state === 'pending').length,
          )
        )
          await this.#systemMessage(this.generations.get(identity.account)!, publishNudge);
      },
      tick: async (seats, now) => this.#tick(seats, now),
      freeze: this.options.freeze,
      closed: async (identity) => {
        const platform = this.generations.get(identity.account)!;
        if (!this.options.identities.current(identity.slot)?.retired)
          await this.options.identities.retire(platform);
        this.#subscriptions.get(identity.account)?.close();
      },
      observe: this.options.observe,
    });
  }
  async #tick(seats: readonly SeatState[], now: number) {
    for (const reminder of this.policy.deadlines(this.options.identities.clock, [now])) {
      if (this.#phases.has(reminder.title)) continue;
      this.#phases.add(reminder.title);
      const text = reminder.title === 'landing' ? landingNotice : finalNotice;
      this.board.publish('system', { type: 'FACT', content: text });
      for (const seat of seats)
        if (!seat.failed) await this.#systemMessage(this.generations.get(seat.identity.account)!, text);
      this.options.observe?.({ kind: 'deadline.notice', at: now, title: reminder.title });
    }
    const targets = this.policy.idle(
      now - this.options.identities.clock.started,
      seats.map((seat) => ({
        account: seat.identity.account,
        inTurn: seat.busy,
        pending: this.inboxes
          .get(seat.identity.account)!
          .states()
          .filter((row) => row.state === 'pending').length,
        retired: seat.failed,
        idleMs: now - seat.lastEnd,
      })),
    );
    for (const account of targets) await this.#systemMessage(this.generations.get(account)!, idleNudge);
  }
  attached(): Record<string, () => AttachedMedium> {
    return {
      context: () => {
        const adapter = this.board.adapter(this.actors);
        return {
          ...adapter,
          invoke: async (action) => {
            const result = await adapter.invoke(action);
            if (['publish', 'retire'].includes(action.op)) {
              const value = result.value as { status?: string; gist_id?: number };
              if (value.status === 'admitted' && value.gist_id) {
                const note = this.board.retained().find((n) => n.id === value.gist_id);
                if (note)
                  for (const identity of this.members.values())
                    if (
                      identity.slot !== note.thread_id &&
                      this.options.identities.current(identity.slot)?.username === identity.username &&
                      !this.options.identities.current(identity.slot)?.retired
                    )
                      this.notices.enqueue(identity.username, {
                        id: 'gist-' + note.id,
                        kind: 'board-gist',
                        text: this.board.render([note]),
                        gist: note.id,
                      });
              }
            }
            return result;
          },
        };
      },
      messages: () => ({
        capabilities: [],
        manifest: {
          send: { topic: 'private', effect: 'write' },
          directory: { topic: 'private', effect: 'read' },
          inbox: { topic: 'private', effect: 'read' },
          post: { topic: 'private', effect: 'write' },
        },
        // The Host replays prior receipts before this check. Refuse known stale
        // destinations before opening a pending external write, never reroute them.
        validate: (action) => {
          if (action.op !== 'send' && action.op !== 'post') return;
          const input = object(action.input);
          if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 16000)
            invalid('INVALID');
          if (action.op !== 'send') return;
          if (typeof input.to !== 'string') invalid('INVALID');
          const recipient = this.generations.get(input.to);
          if (!recipient) invalid('DENIED');
          const active = this.options.identities.current(recipient.slot);
          if (
            !active ||
            active.retired ||
            active.username !== recipient.username ||
            active.generation !== recipient.generation ||
            active.mmId !== recipient.mmId
          )
            invalid('DENIED');
        },
        invoke: async (action) => {
          const identity = this.members.get(action.subject);
          if (!identity) throw Error('Unknown messaging member');
          const input = action.input as { to?: string; text?: string };
          if (action.op === 'directory')
            return {
              value: this.options.slots.map((slot) => {
                const member = this.options.identities.current(slot)!;
                return {
                  slot,
                  username: member.username,
                  generation: member.generation,
                  retired: member.retired ?? false,
                };
              }),
              effect: 'none',
            };
          if (action.op === 'inbox')
            return {
              value: this.inboxes.get(identity.username)!.history() as unknown as Json,
              effect: 'none',
            };
          if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 16000)
            throw Error('Invalid message');
          if (action.op === 'send') {
            const recipient = typeof input.to === 'string' ? this.generations.get(input.to) : undefined;
            if (!recipient) throw Error('Unknown recipient');
            return {
              value: await this.options.identities.direct(identity, recipient, input.text),
              effect: 'committed',
            };
          }
          const c = this.options.identities.config;
          return {
            value: (
              await api<{ id: string }>(
                c.mattermost,
                '/api/v4/posts',
                'POST',
                { channel_id: c.channels[0], message: input.text },
                'Bearer ' + identity.mmToken,
              )
            ).value,
            effect: 'committed',
          };
        },
        disconnect: async () => {},
      }),
    };
  }
  environment(base: ExecutionEnvironment) {
    const processEnvironment: ExecutionEnvironment = {
      ...base,
      execute: async (lease, command, io) => {
        if (!io.start) throw Error('Missing trusted session start identity');
        const input = io.start,
          identity = this.members.get(input.self.id);
        if (!identity) throw Error('Unregistered native member');
        const pending = this.#groupBatches.get(identity.username);
        const batch =
          pending &&
          pending.prompt === input.prompt &&
          (!pending.activation || pending.activation === input.activation.id)
            ? pending
            : undefined;
        if (batch) batch.activation = input.activation.id;
        const c = this.options.identities.config,
          clientEnvironment = {
            AGENSH_GIT_URL: this.options.clientServices?.gitea ?? c.gitea,
            AGENSH_REPOSITORY_URL: (this.options.clientServices?.gitea ?? c.gitea) + '/team/main.git',
            AGENSH_GIT_TOKEN: identity.gitToken,
            AGENSH_MM_URL: this.options.clientServices?.mattermost ?? c.mattermost,
            AGENSH_MM_TOKEN: identity.mmToken,
            AGENSH_USERNAME: identity.username,
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'http.extraHeader',
            GIT_CONFIG_VALUE_0: 'Authorization: token ' + identity.gitToken,
          };
        const staged = groupHistoryInput(
          { ...command, env: { ...command.env, AGENSH_CLIENT_ENV: JSON.stringify(clientEnvironment) } },
          batch?.files ?? [],
          io.input,
        );
        return base.execute(lease, staged.command, {
          ...io,
          input: staged.input,
          onLine: async (line) => {
            const reply = await io.onLine(line);
            const frame = JSON.parse(line) as { type: string };
            // A validated tool call or final proves the recipient handled this
            // prompt. Queue admission or a failed bootstrap cannot acknowledge it.
            if (
              batch &&
              ['call', 'final'].includes(frame.type) &&
              this.#groupBatches.get(identity.username) === batch
            ) {
              this.inboxes.get(identity.username)?.acknowledge(batch.events);
              this.notices.sentInPrompt(identity.username, batch.events);
              this.policy.turn(identity.username, this.board.newest(identity.slot));
              this.#groupBatches.delete(identity.username);
            }
            return reply;
          },
        });
      },
    };
    // Identity and reply observers see the original NativeInput before encoding.
    return noticeEnvironment(
      processEnvironment,
      this.notices,
      (_key, input) => {
        const identity = this.members.get(input.self.id);
        if (!identity) throw Error('Unregistered native member');
        return identity.username;
      },
      {
        promptEvents: (account, input) => {
          const batch = this.#groupBatches.get(account);
          return batch &&
            batch.prompt === input.prompt &&
            (!batch.activation || batch.activation === input.activation.id)
            ? batch.events
            : [];
        },
        delivered: (delivery) => {
          this.inboxes
            .get(delivery.account)
            ?.acknowledge(delivery.lease.notices.filter((n) => n.kind === 'direct-message').map((n) => n.id));
          for (const notice of delivery.lease.notices)
            if (notice.gist !== undefined) this.board.advance(delivery.account, notice.gist);
        },
      },
    );
  }
  tools(): SessionTool[] {
    const boardTools: Array<{
      name: string;
      op: string;
      properties: Record<string, Json>;
      required: string[];
    }> = [
      {
        name: 'board_publish',
        op: 'publish',
        properties: {
          type: { type: 'string' },
          content: { type: 'string' },
          delegation: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['type', 'content'],
      },
      {
        name: 'board_write',
        op: 'publish',
        properties: {
          type: { type: 'string' },
          content: { type: 'string' },
          delegation_id: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['type', 'content'],
      },
      { name: 'board_read', op: 'render', properties: {}, required: [] },
      { name: 'board_snapshot', op: 'snapshot', properties: {}, required: [] },
      { name: 'board_history', op: 'history', properties: { query: { type: 'string' } }, required: [] },
      {
        name: 'board_grep',
        op: 'grep',
        properties: { words: { type: 'string' }, types: { type: 'string' }, limit: { type: 'integer' } },
        required: [],
      },
      {
        name: 'board_unfold',
        op: 'unfold',
        properties: { labels: { type: 'array', items: { type: 'string' } } },
        required: ['labels'],
      },
      { name: 'retire', op: 'retire', properties: { reason: { type: 'string' } }, required: [] },
    ];
    return [
      ...boardTools.map((tool) => ({
        name: tool.name,
        description: 'Shared public context Board ' + tool.op + '.',
        inputSchema: {
          type: 'object',
          properties: tool.properties,
          required: tool.required,
          additionalProperties: false,
        } as Json,
        target: { medium: 'context', topic: 'state', op: tool.op },
      })),
      ...['send', 'directory', 'inbox', 'post'].map((op) => ({
        name: 'messages_' + op,
        description: 'Team messaging ' + op + '.',
        inputSchema: {
          type: 'object',
          properties:
            op === 'send'
              ? { to: { type: 'string' }, text: { type: 'string' } }
              : op === 'post'
                ? { text: { type: 'string' } }
                : {},
          ...(op === 'send' ? { required: ['to', 'text'] } : op === 'post' ? { required: ['text'] } : {}),
          additionalProperties: false,
        } as Json,
        target: { medium: 'messages', topic: 'private', op },
      })),
    ];
  }
  async close(retire = false) {
    for (const subscription of this.#subscriptions.values()) subscription.close();
    const failures: unknown[] = [];
    try {
      if (retire)
        for (const slot of this.options.slots) {
          const identity = this.options.identities.current(slot);
          if (identity && !identity.retired)
            try {
              await this.options.identities.retire(identity);
            } catch (error) {
              failures.push(error);
            }
        }
    } finally {
      this.#groupBatches.clear();
      for (const inbox of this.inboxes.values()) inbox.close();
      this.board.close();
      this.notices.close();
    }
    if (failures.length) throw new AggregateError(failures, 'External identity retirement failed');
  }
}
