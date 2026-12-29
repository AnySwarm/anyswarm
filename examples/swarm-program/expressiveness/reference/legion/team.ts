import {
  definePolicy,
  defineMedium,
  type Handle,
  type Json,
  type Program,
  type Member,
  type Assembly,
  type Swarm,
} from '@anyswarm/core/build';
import { createHost, type Profile } from '@anyswarm/core/run';
import type { Action, AttachedMedium } from '@anyswarm/core/adapters';
import type { SessionTool } from '@anyswarm/core/sessions';
import { object, request, requireThat, text } from '../../common.js';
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
  tickMs?: number;
  onCall?: (action: Action, actor: string, reply: Json) => void;
};

export class Team {
  readonly board: TeamBoard;
  readonly loop: TeamLoop;
  readonly program: Program<null>;
  readonly prompts: TeamPrompts;
  readonly #options: TeamOptions;
  readonly #members = new Map<string, Member>();
  readonly #commands = new Map<string, Command>();
  #lastCommands: Command[] = [];

  constructor(options: TeamOptions) {
    this.#options = options;
    this.prompts = options.prompts ?? defaultPrompts;
    this.loop = new TeamLoop(options.names, options.timing);
    this.board = new TeamBoard(options.names, (name, notice, at) => this.loop.notice(name, notice, at));
    const board = defineMedium({
      name: 'message_board', attached: 'board',
      tools: teamTools.filter((tool) => 'medium' in tool.target && tool.target.medium === 'message_board'),
    });
    const git = options.repository ? defineMedium({
      name: 'local_workspace', attached: 'git',
      tools: teamTools.filter((tool) => 'medium' in tool.target && tool.target.medium === 'local_workspace'),
    }) : undefined;
    this.program = definePolicy({
      name: 'legion-team4',
      now: options.now,
      tickMs: options.tickMs ?? 1000,
      failures: 'handle',
      setup: async (s) => {
        const use = git ? [board, git] : [board];
        for (const name of options.names)
          this.#members.set(name, await s.spawn({ name, profile: 'peer', use }));
        await this.#advance(s, options.now(), false);
      },
      onEvent: async (s, event) => {
        if (event.kind === 'tick') return void await this.#advance(s, event.at, true);
        if (!('turn' in event)) return;
        const command = this.#commands.get(event.turn.id);
        if (!command) return; // A late terminal belongs to an already closed turn.
        const member = this.member(command.agent);
        requireThat(member.id === event.agent.id && member.generation === event.agent.generation,
          'Unmatched Legion turn');
        if (event.kind === 'accepted') {
          requireThat(this.loop.delivered(command, event.at), 'Unmatched Legion acceptance');
          return;
        }
        if (event.kind === 'refused') this.loop.deferred(command);
        else if (event.kind === 'settled')
          requireThat(this.loop.complete(command), 'Unconfirmed Legion delivery');
        else if (event.kind === 'failed' || event.kind === 'cancelled')
          this.loop.state(command.agent, 'stuck', event.at);
        else throw Error('Unconfirmed Legion delivery');
        this.#commands.delete(event.turn.id);
      },
    });
  }

  async #advance(s: Assembly | Swarm, at: number, reconcile: boolean) {
    const commands = this.loop.tick(at, reconcile);
    this.#lastCommands = commands;
    for (const [index, command] of commands.entries()) {
      try {
        if (command.kind === 'stop') await (s as Swarm).stop(this.member(command.agent));
        else {
          const turn = await s.input(this.member(command.agent), this.input(command));
          this.#commands.set(turn.id, command);
        }
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code && ['FULL', 'DENIED', 'CLOSING', 'INVALID'].includes(code)) {
          this.loop.deferred(command);
          if (code === 'FULL') continue;
        }
        // Later reservations have never entered admission. Preserve earlier turns.
        for (const unsent of commands.slice(index + 1)) this.loop.deferred(unsent);
        throw error;
      }
    }
    if (this.loop.status().state === 'done') await (s as Swarm).finish(this.loop.status());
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

  /** Advance the injected monotonic clock through the Host's serial control queue.
   * Diagnostic observation windows never establish delivery or completion. */
  async advance(handle: Handle) {
    if (this.loop.status().state === 'done') return [];
    await handle.tick();
    return this.#lastCommands;
  }
}
