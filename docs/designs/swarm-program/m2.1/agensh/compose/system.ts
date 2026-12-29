import { context, messages } from './tools.js';
import { invalid, object } from '../../common.js';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Agent, Json } from '@anyswarm/core/build';
import type { AttachedMedium } from '@anyswarm/core/adapters';
import type { ExecutionEnvironment, NativeInput, SessionCommand, SessionTool } from '@anyswarm/core/sessions';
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
  readonly #groupFiles = new Map<string, GroupHistoryFile[]>();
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
      clock: this.options.identities.clock,
      initial: this.options.slots.map((slot) => this.#generation(this.options.identities.current(slot)!)),
      now: this.#now,
      staggerMs: this.options.staggerMs,
      tickMs: this.options.tickMs,
      media: [messages],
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
      inbox: {
        peek: async (identity, member) => {
          const { account, slot } = identity;
          const batch = this.inboxes.get(account)!.reserve();
          if (!batch) return;
          const release = this.notices.holdPrompt(
            account,
            batch.events.map((event) => event.id),
          );
          try {
            const group = await groupBatch(
              batch.events,
              join(this.options.directory, 'group-history', account),
              account,
            );
            const files: GroupHistoryFile[] = [];
            if (group.path && group.reference)
              files.push({ reference: group.reference, body: await readFile(group.path, 'utf8') });
            this.#groupFiles.set(account, files);
            const suffix = group.reference
              ? '\nFull group history: ' + group.reference + '; earlier mentions: ' + group.mentions
              : '';
            this.policy.turn(account, this.board.newest(slot));
            const view = this.board.preview(account);
            return {
              value: group.inline.map((event) => event.text).join('\n') + suffix + '\n\n' + view.text,
              receipt: {
                member: JSON.stringify([member.run, member.id, member.generation]),
                resolve: (state) => {
                  this.#groupFiles.delete(account);
                  if (state === 'uncertain') return batch.resolve('unknown');
                  if (state === 'confirm') this.board.advance(account, view.highest);
                  release(state === 'confirm');
                  batch.resolve(state === 'confirm' ? 'sent' : 'pending');
                },
              },
            };
          } catch (error) {
            release(false);
            batch.resolve('pending');
            throw error;
          }
        },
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
    const stagedEnvironment = {
      ...base,
      execute: (lease, command, io) => {
        const input = JSON.parse(io.input) as NativeInput<string>,
          identity = this.members.get(input.self.id);
        if (!identity) throw Error('Unregistered native member');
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
          this.#groupFiles.get(identity.username) ?? [],
          io.input,
        );
        return base.execute(lease, staged.command, { ...io, input: staged.input });
      },
    } satisfies ExecutionEnvironment;
    return noticeEnvironment(
      stagedEnvironment,
      this.notices,
      (_key, input) => {
        const identity = this.members.get(input.self.id);
        if (!identity) throw Error('Unregistered native member');
        return identity.username;
      },
      {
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
    return [...context.tools, ...messages.tools];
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
      for (const inbox of this.inboxes.values()) inbox.close();
      this.board.close();
      this.notices.close();
    }
    if (failures.length) throw new AggregateError(failures, 'External identity retirement failed');
  }
}
