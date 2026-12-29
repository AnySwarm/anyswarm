import { definePolicy, type Agent, type Member, type Assembly, type Turn } from '@anyswarm/core/build';
import { type Trial } from '../../live/trial.js';

export const compilerInstructions = `Develop the expression compiler together through Git only. Every member has a private checkout and the same task; nobody is assigned a module. Inspect README.md, TEAM.md, published modules and current_tasks. Select useful open work yourself. Claim work by creating a descriptive file current_tasks/<chosen-task>, committing it and pushing normally. Only a successful push acquires that exact file. Keep README.md, TEAM.md, compile.mjs and current_tasks/.gitkeep unchanged. Put new documentation in a separate file. If a push is rejected, inspect the error and fetch the remote state. Correct any protected path edits before publishing. If another member claimed the same work, inspect the actual locks and choose again. Different file paths can describe equivalent tasks; there is no semantic lock manager. Never force push. Keep unfinished locks, preserve peer commits, merge and resolve conflicts explicitly, validate the combined tree, and publish your contribution and deletion of your completed lock together. Do not send application messages to peers. Store progress and handoff information in Git so a fresh generation can resume without private session history. Implement lexer.mjs, parser.mjs and codegen.mjs according to TEAM.md, using compile.mjs unchanged. End each turn after a useful published checkpoint and include its commit in your response.`;
export interface CompilerTrialOptions {
  names?: readonly string[];
  generations?: number;
  remote: string;
  prompt?: string;
  /** Deployment hook may prepare a private clone before activation. It must never
   * copy another member's unpublished tree or private session history. */
  prepare?: (name: string, generation: number, member: Agent) => Promise<void>;
  onMember?: (name: string, generation: number, member: Agent) => void;
}
/** Fresh Agent identities require fresh leases and native sessions. The profile
 * and environment are operator choices; a Docker environment gives each new
 * generation a new container, while localWorktree gives only a fresh process. */
export function compilerTrial(options: CompilerTrialOptions): Trial {
  const names = options.names ?? ['alpha', 'beta', 'gamma'];
  const generations = options.generations ?? 2;
  if (!Number.isSafeInteger(generations) || generations < 1 || !names.length)
    throw Error('Invalid compiler trial membership');
  const pending = new Map<string, { name: string; generation: number; member: Member; turn: Turn }>();
  const prompt =
    options.prompt ??
    'Read TEAM.md and build the integer expression compiler. Choose your own unfinished task.';
  async function join(c: Assembly, name: string, generation: number) {
    const member = await c.spawn({ name: name + '-generation-' + generation, profile: 'peer' });
    options.onMember?.(name, generation, member);
    await options.prepare?.(name, generation, member);
    const turn = await c.input(
      member,
      prompt +
        '\nThe shared Git remote is ' +
        options.remote +
        '. If this workspace has no clone, clone the remote into a fresh project directory first. This is generation ' +
        generation +
        '.',
    );
    pending.set(turn.id, { name, generation, member, turn });
  }
  return {
    roles: { peer: { workspace: 'writable', tools: [], instructions: compilerInstructions } },
    managed: {},
    limits: {
      maxMembers: names.length,
      maxConcurrent: names.length,
      maxActivations: names.length * generations,
      maxQueue: names.length,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
    },
    program: definePolicy({
      name: 'git-compiler-reference-policy',
      async setup(s) {
        for (const name of names) await join(s, name, 1);
      },
      async onEvent(c, event) {
        if (event.kind !== 'settled') return;
        const seat = pending.get(event.turn.id);
        if (!seat || seat.member.id !== event.agent.id || seat.member.generation !== event.agent.generation)
          throw Error('Unexpected compiler turn');
        await c.stop(seat.member);
        pending.delete(event.turn.id);
        if (seat.generation < generations) await join(c, seat.name, seat.generation + 1);
        if (!pending.size) await c.finish({ seats: names.length, generations });
      },
    }),
  };
}
