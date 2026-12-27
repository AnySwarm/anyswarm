import { randomBytes } from 'node:crypto';
import { defineSwarm, type Agent, type Controller, type Medium, type Setup } from '@anyswarm/core/build';
import type { ManagedDefinition } from '@anyswarm/core/adapters';
import { agenshContext, agenshOps, type PublicContext } from '../agensh.js';
import { initial, invalid, object, request, requireThat, text } from '../common.js';
import { operation, type Role, type Trial } from './trial.js';

export type Organization = 'legion' | 'git' | 'agensh';
const string = { type: 'string' };
function contextRead(op: 'inspect' | 'inbox', help: string) {
  const tool = operation('context', op, help, { before: string });
  return { ...tool, inputSchema: { ...object(tool.inputSchema), required: [] } };
}

export const contextTools = [
  operation('context', 'claim', 'Announce an intention. This is not a lock. Multiple claims may overlap.', { task: string }),
  contextRead('inspect', 'Read recent public claims, suggestions, acceptances, publications and retirements. ' +
    'For an earlier page, pass the returned older value as before. The latest handoff stays visible on the first page.'),
  operation('context', 'send', 'Send a private message to a peer who declared an intention.', { to: string, body: string }),
  contextRead('inbox', 'Read your own recent private messages in chronological order. ' +
    'For earlier messages pass the first returned message id as before. An empty page ends the history.'),
  operation('context', 'suggest', 'Suggest a change for a peer, using a new short suggestion ID.', { id: string, task: string, body: string }),
  operation('context', 'accept', 'Adopt a peer suggestion by its ID.', { id: string }),
  operation('context', 'publish', 'Announce a verified contribution already integrated on main. Give the full commit hash.', {
    commit: string, summary: string,
  }),
  operation('context', 'retire', 'Volunteer to leave after integration. Give your published full commit as checkpoint. End this turn immediately after acceptance.', {
    checkpoint: string, reason: string,
  }),
];

/** The replacement allowance belongs to this Program. Never inherit the previous private mailbox. */
export function handoverContext(eligible: () => boolean): ManagedDefinition {
  return {
    manifest: agenshContext.manifest,
    run(tx, action) {
      if (action.op === 'retire') {
        if (!eligible() || tx.get('replacement')) return invalid('FULL');
        tx.put('replacement', action.subject);
      }
      return agenshContext.run(tx, action);
    },
  };
}

export type Observation = {
  id: string;
  author: string;
  text: string;
  argv: string[];
}

const board: ManagedDefinition = {
  manifest: { write: { topic: 'state', effect: 'write' }, read: { topic: 'state', effect: 'read' } },
  run(tx, action) {
    const observations = (tx.get('recent') ?? []) as Observation[];
    if (action.op === 'read') return observations;
    const { text: summary, argv } = object(action.input);
    if (!Array.isArray(argv) || argv.length > 12 || argv.some(arg => typeof arg !== 'string' || arg.length > 128))
      return invalid('INVALID');
    const item = { id: action.operationId, author: action.subject, text: text(summary, 800), argv };
    const recent = [...observations, item];
    while (Buffer.byteLength(JSON.stringify(recent)) > 48000) recent.shift();
    tx.put('recent', recent);
    return item;
  },
};

const goals = {
  legion: 'Reconstruct Pastel, a color command-line application, in your own independent solution/ directory. ' +
    'You have a passive board, no notifications or shared filesystem. You decide whether, when and what to share. ' +
    'Finish a minimal runnable baseline in your first turn to make later improvements measurable. ' +
    'When building on a peer observation, identify its full ID and affected behavior in a source comment or regression test.',
  git: 'Reconstruct fd, a file-search command-line application, together in the shared solution/ directory. ' +
    'Use your own independent clone. Follow TEAM.md for task locks, peer integration and publication. ' +
    'Choose your own work and change course if a lock is taken. Leave time for integration. Release locks before final.',
  agensh: 'Reconstruct Pandoc, a document conversion command-line application, together in the shared solution/ directory. ' +
    'Use your independent clone and TEAM.md. Publish each integrated change with its full commit hash and a reproducible example. ' +
    'You can negotiate overlapping intentions, message peers, and adopt suggestions. Once your contribution is integrated, ' +
    'you may volunteer to retire with a useful public handoff. One replacement is available for this team.',
};
const common = [
  'Use the reference executable at /opt/programbench/executable and the accompanying allowed documentation.',
  'Study observable behavior and write original source. Do not inspect the original project source or hidden tests,',
  'copy the reference into your answer, use external resources, or launch other agents.',
  'In solution/, provide compile.sh to build ./executable offline without access to the reference.',
  'Keep only source and build instructions in the submission. Do not submit binaries, caches, or private data.',
  'There are four active seats and a shared hour, including five minutes for final checks.',
  'Make an early runnable version and improve it. Decide the next step yourself. No task is assigned.',
  'Each turn has a four-minute hard stop. Spend about 1–2 minutes, test and save your work, then return a brief update.',
  'If interrupted is true, inspect the current state and verify any external effects before continuing.',
  'Allow time for another turn. A final turn is for final checks, delivery and limitations, not starting new work.',
].join(' ');

export function longTrial(mode: Organization, remaining: () => number): Trial {
  const seats = new Map<string, Agent>();
  const rounds = new Map<string, number>();
  const waiting = new Set<string>();
  const closing = new Set<string>();
  const interrupted = new Set<string>();
  const shared = mode === 'agensh' ? 'context' : 'board';
  const ops = mode === 'agensh' ? agenshOps : ['write', 'read'];
  const managed: Trial['managed'] = {};
  if (mode === 'legion') managed.board = board;
  if (mode === 'agensh') managed.context = handoverContext(() => remaining() > 300000);
  let medium: Medium | undefined;

  async function activate(c: Setup | Controller, a: Agent, phase: 'work' | 'final', newcomer = false) {
    const round = (rounds.get(a.id) ?? 0) + 1;
    rounds.set(a.id, round);
    await c.activate(a, {
      phase, round, newcomer,
      ...(interrupted.has(a.id) && { interrupted: true }),
      ...(round === 1 && mode === 'agensh' && { privateMarker: randomBytes(16).toString('hex') }),
      ...(round > 1 && { secondsRemaining: Math.floor(remaining() / 1000) }),
    }, request(phase + '-' + a.id + '-' + round));
  }
  async function join(c: Setup | Controller, name: string, newcomer = false) {
    const a = await c.spawn({ name, profile: 'peer' }, request('spawn-' + name));
    seats.set(a.id, a);
    if (medium) await c.bind(a, medium, [{ topic: 'state', ops }], initial('bind-' + name));
    await activate(c, a, 'work', newcomer);
  }

  const peer: Role = {
    workspace: 'writable',
    instructions: [goals[mode], common, ...(mode === 'agensh' ? [
      'Never disclose your privateMarker. A newcomer starts from public context and the integrated repository only.',
      'If newcomer is true, read your inbox first, then inspect public context. Before editing, fetch main and',
      'use git show with the full public retirement checkpoint hash to verify the integrated handoff in your clone.',
    ] : [])].join(' '),
    tools: mode === 'git' ? [] : mode === 'agensh' ? contextTools : [
      operation('board', 'read', 'Read recent public observations and reproducible test inputs.'),
      operation('board', 'write', 'Share an observation. Include an example argv array (without the executable), or [] if none.', {
        text: string, argv: { type: 'array', items: string },
      }),
    ],
  };
  return {
    roles: { peer }, managed,
    limits: {
      maxMembers: 4, maxConcurrent: 4, maxSubscriptions: 0, maxQueue: 4,
      maxRedeliveries: 0, maxActivations: 2147483647, turnMs: 240000,
    },
    program: defineSwarm<null>({
      name: mode + '-project',
      async setup(s) {
        if (mode !== 'git') medium = await s.mount(shared, { ownership: 'owned', adapter: shared, config: {} }, request('mount'));
        await Promise.all(Array.from({ length: 4 }, (_, i) => join(s, 'member-' + i)));
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        const handled = new Set<string>();
        let replaced = false;
        for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (event.kind === 'activation.unknown') throw Error('Unconfirmed writer');
          if (!['activation.settled', 'activation.failed', 'activation.cancelled'].includes(event.kind) ||
              !event.subject || !event.actorId || handled.has(event.subject.id)) continue;
          handled.add(event.subject.id);
          const a = seats.get(event.actorId);
          requireThat(a, 'Unknown member');
          // Never replay the old turn or an external write. Only a positively ended
          // work turn can be followed by a new input within the original window.
          if (event.kind === 'activation.settled') interrupted.delete(a.id);
          else {
            if (closing.has(a.id) || interrupted.has(a.id)) throw Error('Unfinished final or repeated interruption');
            interrupted.add(a.id);
          }
          if (closing.delete(a.id)) {
            if (!closing.size) return c.finish({ finals: seats.size, replaced }, request('done'));
            continue;
          }
          if (mode === 'agensh' && !replaced) {
            const context = await c.invoke(medium!, 'inspect', {}, request('inspect-' + event.subject.id));
            if ((context.value as PublicContext).retirements.some(r => r.author === a.id)) {
              const stop = await c.stop(a, request('retire-' + a.id));
              requireThat(stop.status === 'confirmed', 'Cannot replace a live writer');
              seats.delete(a.id);
              replaced = true;
              await join(c, 'successor', true);
              continue;
            }
          }
          if (remaining() > 300000) {
            await activate(c, a, 'work');
            continue;
          }
          waiting.add(a.id);
          if (waiting.size !== seats.size) continue;
          for (const member of seats.values()) {
            closing.add(member.id);
            await activate(c, member, 'final');
          }
        }
      },
    }),
  };
}
