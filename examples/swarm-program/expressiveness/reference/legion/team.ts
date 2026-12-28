import {
  defineSwarm,
  type Agent,
  type Handle,
  type Json,
  type Program,
  type Fact,
  type ObservationCursor,
} from '@anyswarm/core/build';
import { createHost, type Profile } from '@anyswarm/core/run';
import type { Action, AttachedMedium } from '@anyswarm/core/adapters';
import type { SessionTool } from '@anyswarm/core/sessions';
import { initial, object, request, requireThat, text } from '../../common.js';
import { operation } from '../../live/trial.js';
import { BoardRefusal, TeamBoard } from './board.js';
import { TeamLoop, type Command, type teamTiming } from './loop.js';
import { workspaceOps, type SharedMain, type WorkspaceOp } from './repository.js';

export type TeamPrompts = {
  first: string;
  ordinary: string;
  final: string;
  recovery: string;
  team: string;
};
const defaultPrompts: TeamPrompts = {
  team: 'Build one program with your peers. Choose your own work. Share verified contributions on main.',
  first: 'Read the board and sync main. Post your plan, test small changes and publish them.',
  ordinary: 'Read the board and sync main. Check existing work and continue the most useful missing part.',
  recovery: 'Your previous turn was interrupted. Check the board and your workspace before continuing.',
  final: 'Stop publishing. Sync main, run ./compile.sh and verify ./executable, then finish.',
};

const string = { type: 'string' };
function boardTool(
  op: string,
  help: string,
  properties: Record<string, Json>,
  required: string[] = [],
): SessionTool {
  const tool = operation('message_board', op, help, properties);
  return { ...tool, inputSchema: { ...object(tool.inputSchema), required } };
}
const page = {
  channel: string,
  unread: { type: 'boolean' },
  compact: { type: 'boolean' },
  after: { type: 'integer' },
  limit: { type: 'integer' },
};
export const teamTools: SessionTool[] = [
  operation('local_workspace', 'status', 'Inspect your private checkout and recent commits.'),
  operation('local_workspace', 'diff', 'Inspect your uncommitted changes.'),
  operation('local_workspace', 'commit', 'Commit only the listed files locally.', {
    files: { type: 'array', items: string },
    message: string,
  }),
  operation('local_workspace', 'sync', 'Fetch and merge the team main branch into your checkout.'),
  operation(
    'local_workspace',
    'publish',
    'Sync, then push your commits without forcing. Resolve conflicts locally.',
  ),
  boardTool(
    'post',
    'Post to channel general. To start a thread omit reply_to or use null. To reply use an existing message ID. Zero is not a message ID. Mention teammates with @name.',
    { text: string, channel: string, reply_to: { type: ['integer', 'null'] } },
    ['text'],
  ),
  boardTool('read', 'Read messages. Unread mode advances only your own cursor.', page),
  boardTool(
    'wait',
    'Wait for joined-channel activity from its cursor, or unread messages. Timeout is 0 through 25 seconds.',
    {
      channel: string,
      unread: { type: 'boolean' },
      compact: { type: 'boolean' },
      cursor: { type: ['integer', 'null'] },
      timeout: { type: 'number', minimum: 0, maximum: 25 },
    },
  ),
];

type TeamOptions = {
  names: readonly string[];
  now: () => number;
  repository?: Pick<SharedMain, 'tool'>;
  prompts?: TeamPrompts;
  timing?: Partial<typeof teamTiming>;
  onCall?: (action: Action, actor: string, reply: Json) => void;
};

export class Team {
  readonly board: TeamBoard;
  readonly loop: TeamLoop;
  readonly program: Program<null>;
  readonly prompts: TeamPrompts;
  readonly #options: TeamOptions;
  readonly #members = new Map<string, Agent>();
  readonly #commands = new Map<string, Command>();
  readonly #terminal = new AbortController();
  readonly #received: { fact: Fact; at: number }[] = [];
  #sequence = 0;
  #setup = false;
  #uncertain = false;

  constructor(options: TeamOptions) {
    this.#options = options;
    this.prompts = options.prompts ?? defaultPrompts;
    this.loop = new TeamLoop(options.names, options.timing);
    this.board = new TeamBoard(options.names, (name, notice, at) => this.loop.notice(name, notice, at));
    let after: ObservationCursor;
    this.program = defineSwarm<null>({
      name: 'legion-team4',
      setup: async (s) => {
        const board = await s.mount(
          'message_board',
          { ownership: 'attached', adapter: 'board', config: {} },
          request('board'),
        );
        const git = options.repository
          ? await s.mount(
              'local_workspace',
              { ownership: 'attached', adapter: 'git', config: {} },
              request('git'),
            )
          : undefined;
        for (const name of options.names) {
          const member = await s.spawn({ name, profile: 'peer' }, request('join-' + name));
          this.#members.set(name, member);
          await s.bind(
            member,
            board,
            [{ topic: 'state', ops: ['post', 'read', 'wait'] }],
            initial('board-' + name),
          );
          if (git)
            await s.bind(member, git, [{ topic: 'state', ops: [...workspaceOps] }], initial('git-' + name));
        }
        after = (await s.snapshot()).cursor;
        for (const command of this.loop.tick(options.now())) {
          const activation = await s.activate(
            this.member(command.agent),
            this.input(command),
            request('first-' + command.agent),
          );
          this.#commands.set(activation.id, command);
        }
        this.#setup = true;
      },
      controller: async (c) => {
        const signal = AbortSignal.any([c.signal, this.#terminal.signal]);
        for await (const fact of c.watch(c.run, { after, signal })) {
          if (fact.subject?.kind === 'activation') this.#received.push({ fact, at: options.now() });
        }
        if (!c.signal.aborted) await c.finish(this.loop.status(), request('team-finished'));
      },
    });
  }

  name(id: string) {
    for (const [name, member] of this.#members) if (member.id === id) return name;
    throw Error('Unknown member identity');
  }
  member(name: string) {
    const member = this.#members.get(name);
    requireThat(member, 'Unknown member');
    return member;
  }
  input(command: Command) {
    const prompt =
      command.phase === 'final'
        ? this.prompts.final
        : command.phase === 'resume'
          ? this.prompts.recovery
          : command.reason === 'start'
            ? this.prompts.first
            : this.prompts.ordinary;
    return {
      name: command.agent,
      phase: command.phase,
      round: command.round,
      reason: command.reason,
      messages: command.messages,
      prompt,
    };
  }

  #adapter(kind: 'git' | 'board'): AttachedMedium {
    const ops = kind === 'git' ? workspaceOps : ['post', 'read', 'wait'];
    return {
      manifest: Object.fromEntries(
        ops.map((op) => [
          op,
          { topic: 'state', effect: ['post', 'commit', 'publish', 'sync'].includes(op) ? 'write' : 'read' },
        ]),
      ),
      capabilities: [],
      invoke: async (action) => {
        const name = this.name(action.subject);
        const args = object(action.input);
        let value: Json;
        try {
          if (kind === 'git')
            value = JSON.parse(
              JSON.stringify(await this.#options.repository!.tool(name, action.op as WorkspaceOp, args)),
            ) as Json;
          else if (action.op === 'post')
            value = this.board.post(name, { ...args, text: text(args.text, 16_000) }, this.#options.now());
          else if (action.op === 'read') value = this.board.read(name, args);
          else value = await this.board.wait(name, args, action.signal);
        } catch (error) {
          if (action.signal.aborted) throw error;
          value = { ok: false, error: error instanceof BoardRefusal ? error.message : 'operation_failed' };
        }
        this.#options.onCall?.(action, name, value);
        return { value, effect: 'unverified' };
      },
      async disconnect() {},
    };
  }

  async start(profile: Profile, deadlineMs = 12_600_000) {
    const host = createHost({
      cleanupMs: 60_000,
      window: 65536,
      profiles: { peer: { ...profile, externalInput: true, externalControl: true } },
      attached: { board: () => this.#adapter('board'), git: () => this.#adapter('git') },
    });
    return host.start(
      this.program,
      null,
      {
        maxMembers: this.#options.names.length,
        maxConcurrent: this.#options.names.length,
        maxQueue: this.#options.names.length,
        maxSubscriptions: 0,
        maxActivations: 10_000,
        maxRedeliveries: 0,
        turnMs: this.loop.timing.turn,
        deadlineMs,
      },
      request('team'),
    );
  }

  /** Operator-driven clock. A tick may only process receipts or submit due
   * commands. Queue admission and dispatch are deliberately separate. */
  async advance(handle: Handle) {
    // Host.start returns a handle before asynchronous setup finishes.
    if (!this.#setup) return [];
    if (this.#uncertain) throw Error('Unconfirmed Legion delivery requires operator reconciliation');
    const now = this.#options.now();
    for (const { fact, at } of this.#received.splice(0)) {
      const cmd = fact.subject && this.#commands.get(fact.subject.id);
      if (!cmd) continue;
      if (fact.kind === 'activation.accepted') this.loop.delivered(cmd, at);
      if (fact.kind === 'activation.settled') {
        if ((fact.data as { dispatch?: string })?.dispatch !== 'accepted') {
          this.#uncertain = true;
          throw Error('Unconfirmed Legion delivery');
        }
        this.loop.complete(cmd);
      }
      if (['activation.failed', 'activation.cancelled'].includes(fact.kind)) {
        const dispatch = (fact.data as { dispatch?: string }).dispatch;
        if (dispatch === 'rejected' || dispatch === 'pending') this.loop.deferred(cmd);
        else if (dispatch === 'unknown') {
          this.#uncertain = true;
          throw Error('Unconfirmed delivery');
        } else this.loop.state(cmd.agent, 'stuck', at);
      }
      if (['activation.failed', 'activation.cancelled', 'activation.settled'].includes(fact.kind))
        this.#commands.delete(fact.subject!.id);
      if (fact.kind === 'activation.unknown') {
        this.#uncertain = true;
        throw Error('Unconfirmed worker');
      }
    }
    const commands = this.loop.tick(now, true);
    for (const [index, command] of commands.entries()) {
      const member = this.member(command.agent),
        req = request('clock-' + ++this.#sequence);
      if (command.kind === 'stop') {
        const stop = await handle.stopAgent(member, req);
        requireThat(stop.status === 'confirmed', 'Unconfirmed final stop');
      } else {
        try {
          const activation = await handle.input(member, this.input(command), req);
          this.#commands.set(activation.id, command);
        } catch (error) {
          // tick reserved every due recipient. Only this command may have
          // entered admission; later ones have definitely not been submitted.
          for (const unsent of commands.slice(index + 1)) this.loop.deferred(unsent);
          const code = (error as { code?: string })?.code;
          if (code && ['FULL', 'DENIED', 'CLOSING', 'INVALID'].includes(code)) this.loop.deferred(command);
          else this.#uncertain = true;
          throw error;
        }
      }
    }
    if (this.loop.status().state === 'done') this.#terminal.abort();
    return commands;
  }
}
