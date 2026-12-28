import {
  defineSwarm,
  type Agent,
  type Controls,
  type Json,
  type Medium,
  type Program,
  type Grant,
} from '@anyswarm/core/build';
import { RunClock } from './control.js';
export type Generation = {
  slot: string;
  account: string;
  generation: number;
  profile: string;
  kickoff: Json;
  admittedAt?: number;
};
export type SeatState = {
  member: Agent;
  identity: Generation;
  busy: boolean;
  failed: boolean;
  startedAt: number | undefined;
  lastEnd: number;
};
export type AutonomousOptions = {
  clock: RunClock;
  initial: readonly Generation[];
  now?: () => number;
  tickMs?: number;
  staggerMs?: number;
  media?: readonly { name: string; adapter: string; grants: readonly Grant[] }[];
  onMember(member: Agent, identity: Generation): void;
  retired(identity: Generation): Promise<boolean>;
  replace(identity: Generation, request: string, now: number): Promise<Generation | undefined>;
  /** Return queued external inputs by delivering them to this callback. Mark an
   * input sent only after the callback successfully activates the recipient. */
  dispatch(identity: Generation, deliver: (input: Json) => Promise<void>): Promise<void>;
  settled?(identity: Generation, failed: boolean): Promise<void>;
  tick?(seats: readonly SeatState[], now: number): Promise<void>;
  /** Capture the immutable deadline head before stopping writers. Export only
   * that captured head after positive stop and external credential revocation. */
  freeze?(): Promise<Json>;
  closed?(identity: Generation): Promise<void>;
  observe?(event: Record<string, unknown>): void;
};
const grant = [{ topic: 'state', ops: ['publish', 'read', 'snapshot', 'history', 'render', 'grep', 'unfold', 'retire'] }];
function waitFor<T>(
  next: Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<{ kind: 'event'; value: T } | { kind: 'tick' }> {
  return new Promise((resolve, reject) => {
    const finish = (value: { kind: 'event'; value: T } | { kind: 'tick' }) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(value);
    };
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? Error('Aborted'));
    };
    const timer = setTimeout(() => finish({ kind: 'tick' }), ms);
    signal.addEventListener('abort', abort, { once: true });
    void next.then((value) => finish({ kind: 'event', value }), reject);
  });
}
/** Shared-clock Agensh lifecycle. Business work stays with members. This
 * Controller delivers external input, observes explicit self-retirement and
 * replaces only an admitted generation; it does not select engineering tasks. */
export function autonomousProgram(options: AutonomousOptions): {
  program: Program<null>;
  seats: Map<string, SeatState>;
} {
  const now = options.now ?? Date.now,
    tickMs = options.tickMs ?? 1000,
    stagger = options.staggerMs ?? 30000,
    seats = new Map<string, SeatState>(),
    media: Array<{ medium: Medium; grants: readonly Grant[] }> = [];
  let context: Medium;
  if (options.initial.length < 1 || options.initial.length > 4 || tickMs < 1 || stagger < 0)
    throw Error('Invalid autonomous topology');
  const observe = (event: Record<string, unknown>) => options.observe?.({ ...event, at: now() });
  async function spawn(control: Controls, identity: Generation) {
    const member = await control.spawn(
      { name: identity.account, profile: identity.profile },
      { requestId: 'spawn-' + identity.slot + '-' + identity.generation },
    );
    options.onMember(member, identity);
    await control.bind(member, context, grant, {
      requestId: 'bind-' + identity.slot + '-' + identity.generation,
      ifVersion: 0,
    });
    for (const [index, binding] of media.entries())
      await control.bind(member, binding.medium, binding.grants, {
        requestId: 'bind-' + identity.slot + '-' + identity.generation + '-' + index,
        ifVersion: 0,
      });
    const state: SeatState = {
      member,
      identity,
      busy: false,
      failed: false,
      startedAt: undefined,
      lastEnd: now(),
    };
    seats.set(identity.slot, state);
    observe({
      kind: 'member.created',
      slot: identity.slot,
      account: identity.account,
      generation: identity.generation,
      member: member.id,
    });
    return state;
  }
  async function activate(control: Controls, seat: SeatState, input: Json, key: string) {
    await control.activate(seat.member, input, { requestId: key });
    seat.busy = true;
    if (seat.startedAt === undefined) seat.startedAt = now();
    observe({
      kind: 'turn.requested',
      slot: seat.identity.slot,
      generation: seat.identity.generation,
      member: seat.member.id,
    });
  }
  const program = defineSwarm<null>({
    name: 'agensh-autonomous',
    async setup(s) {
      context = await s.mount(
        'context',
        { adapter: 'context', ownership: 'attached', config: {} },
        { requestId: 'context' },
      );
      for (const spec of options.media ?? [])
        media.push({
          medium: await s.mount(
            spec.name,
            { adapter: spec.adapter, ownership: 'attached', config: {} },
            { requestId: 'mount-' + spec.name },
          ),
          grants: spec.grants,
        });
      for (const identity of options.initial) await spawn(s, identity);
    },
    async controller(c) {
      const snapshot = await c.snapshot(),
        events = c.watch(c.run, { after: snapshot.cursor, signal: c.signal })[Symbol.asyncIterator]();
      let pending = events.next();
      let request = 0;
      const starts = new Map(
        options.initial.map((identity, index) => [identity.slot, options.clock.started + index * stagger]),
      );
      while (now() < options.clock.end) {
        for (const seat of seats.values()) {
          if (seat.failed || seat.busy) continue;
          if (seat.startedAt === undefined) {
            if (now() < (starts.get(seat.identity.slot) ?? options.clock.started)) continue;
            await activate(
              c,
              seat,
              seat.identity.kickoff,
              'kickoff-' + seat.identity.slot + '-' + seat.identity.generation,
            );
            continue;
          }
          await options.dispatch(seat.identity, (input) => activate(c, seat, input, 'input-' + ++request));
        }
        await options.tick?.([...seats.values()], now());
        const result = await waitFor(pending, Math.max(1, Math.min(tickMs, options.clock.end - now())), c.signal);
        if (result.kind === 'tick') continue;
        if (result.value.done) break;
        const event = result.value.value;
        pending = events.next();
        if (!['activation.settled', 'activation.failed'].includes(event.kind)) continue;
        const seat = [...seats.values()].find((state) => state.member.id === event.actorId);
        if (!seat) continue;
        seat.busy = false;
        seat.lastEnd = now();
        const failed = event.kind === 'activation.failed';
        seat.failed = failed;
        observe({
          kind: failed ? 'turn.failed' : 'turn.settled',
          slot: seat.identity.slot,
          generation: seat.identity.generation,
          member: seat.member.id,
        });
        await options.settled?.(seat.identity, failed);
        if (!(await options.retired(seat.identity))) continue;
        const receipt = await c.stop(seat.member, {
          requestId: 'retire-' + seat.identity.slot + '-' + seat.identity.generation,
        });
        if (receipt.status !== 'confirmed' || receipt.execution !== 'stopped')
          throw Error('Retired member still has a writer');
        const replacement = await options.replace(seat.identity, 'retire-' + seat.identity.generation, now());
        if (!replacement) {
          seat.failed = true;
          observe({ kind: 'slot.closed', slot: seat.identity.slot, reason: 'no-admission' });
          continue;
        }
        if (!options.clock.canAdmit(replacement.admittedAt ?? now()))
          throw Error('Replacement was not admitted before the cutoff');
        await spawn(c, replacement);
        observe({ kind: 'member.replaced', slot: replacement.slot, generation: replacement.generation });
      }
      const frozen = (await options.freeze?.()) ?? null;
      observe({ kind: 'deadline.frozen', deadline: options.clock.end });
      for (const seat of seats.values()) {
        const receipt = await c.stop(seat.member, {
          requestId: 'deadline-stop-' + seat.identity.slot + '-' + seat.identity.generation,
        });
        if (receipt.status !== 'confirmed' || receipt.execution !== 'stopped')
          throw Error('Deadline writer remains');
        await options.closed?.(seat.identity);
      }
      await c.finish({ deadline: options.clock.end, frozen }, { requestId: 'deadline-finish' });
    },
  });
  return { program, seats };
}
