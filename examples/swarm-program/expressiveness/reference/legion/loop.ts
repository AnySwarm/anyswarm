/** A Team@4 policy clock. All times are integer milliseconds. A scheduled
 * command becomes work only when the worker actually accepts it. */
export type Alert = { kind: 'mention' | 'thread' | 'channel'; message: number; thread: number; from: string };
export type Phase = 'loop' | 'resume' | 'final' | 'stop';
export type Command = {
  at: number;
  agent: string;
  kind: 'prompt' | 'stop';
  phase: Phase;
  round: number;
  reason: string;
  messages: number[];
};
export type WorkerState = 'idle' | 'working' | 'queued' | 'stuck' | 'absent';
type Wake = { first: number; last: number; reasons: string[]; ids: Set<number>; deferred?: boolean };
type Pending = { last?: number; notices: Map<number, Alert>; wake?: Wake };
type Final = null | 'sent' | 'delivered' | 'done' | 'skipped';

export const teamTiming = {
  every: 1_200_000,
  work: 7_200_000,
  final: 1_200_000,
  turn: 1_800_000,
  quiet: 2_000,
  maxWait: 10_000,
  minGap: 20_000,
  window: 3_600_000,
  maxWakes: 6,
  stuck: 60_000,
  retry: 1_800_000,
  maxNudges: 12,
};
type Timing = typeof teamTiming;

class Participant {
  state: WorkerState = 'idle';
  command?: Command;
  pending?: Pending;
  rounds = 0;
  wakes = 0;
  final: Final = null;
  last?: number;
  wake?: Wake;
  wakeTimes: number[] = [];
  notices = new Map<number, Alert>();
  nudges = 0;
  stuckSince?: number;
  lastNudge?: number;
}

export class TeamLoop {
  readonly members: readonly string[];
  readonly timing: Timing;
  readonly #peers = new Map<string, Participant>();
  #first?: number;
  #final?: number;
  #finished = false;
  #time = -1;

  constructor(
    members: readonly string[],
    options: Partial<Timing> = {},
    previous: Record<string, number> = {},
  ) {
    if (!members.length || new Set(members).size !== members.length) throw Error('Distinct workers required');
    this.members = [...members];
    this.timing = { ...teamTiming, ...options };
    for (const key of members) {
      const p = new Participant();
      p.nudges = previous[key] ?? 0;
      this.#peers.set(key, p);
    }
  }

  #peer(name: string) {
    const member = this.#peers.get(name);
    if (!member) throw Error('Unknown member');
    return member;
  }

  state(agent: string, state: WorkerState, now: number) {
    const p = this.#peer(agent);
    p.state = state;
    if (state === 'stuck') p.stuckSince ??= now;
    else if (state === 'idle') {
      p.stuckSince = undefined;
      p.lastNudge = undefined;
      p.nudges = 0;
    }
  }

  delivered(command: Command, now: number) {
    const p = this.#peer(command.agent);
    if (p.command !== command || command.kind === 'stop' || p.state !== 'queued') return false;
    this.#first ??= now;
    p.state = 'working';
    // The command owns only the notices present when it was prepared. New
    // arrivals stay pending, including an upgraded mention with the same ID.
    for (const [id, alert] of p.pending?.notices ?? []) if (p.notices.get(id) === alert) p.notices.delete(id);
    p.pending = undefined;
    if (command.reason.startsWith('wake:')) {
      // Only acceptance consumes the reserved wake. A mention that arrived
      // in flight still belongs to the next ordinary prompt at the limit.
      p.wakeTimes.push(command.at);
      if (p.wakeTimes.length >= this.timing.maxWakes) p.wake = undefined;
    }
    if (command.phase === 'resume') {
      p.nudges++;
      p.lastNudge = now;
    }
    if (command.phase === 'final') p.final = 'delivered';
    return true;
  }

  deferred(command: Command) {
    const p = this.#peer(command.agent);
    if (p.command !== command || p.state !== 'queued') return false;
    if (command.phase === 'resume') {
      // A recovery never became work. Preserve the stuck clock and allowance.
      p.state = 'stuck';
      p.command = undefined;
      return true;
    }
    if (command.phase === 'final') p.final = null;
    else if (command.phase === 'loop' && command.reason.startsWith('wake:')) {
      p.wakes--;
    } else if (command.phase === 'loop') {
      p.rounds--;
    }
    if (p.pending) {
      const pending = p.pending;
      const notices = new Map([...pending.notices, ...p.notices]);
      p.notices = new Map([...notices].slice(-100));
      if (pending.wake) {
        const newer = p.wake;
        p.wake = newer
          ? {
              first: newer.first,
              last: newer.last,
              reasons: [...pending.wake.reasons, ...newer.reasons].slice(-10),
              ids: new Set([...pending.wake.ids, ...newer.ids]),
            }
          : { ...pending.wake, deferred: true };
      }
      p.last = pending.last;
      p.pending = undefined;
    }
    p.state = 'idle';
    p.command = undefined;
    return true;
  }

  complete(command: Command) {
    const p = this.#peer(command.agent);
    if (p.state !== 'working' || p.command !== command) return false;
    if (command.phase === 'final') p.final = 'done';
    p.command = undefined;
    this.state(command.agent, 'idle', command.at);
    return true;
  }

  notice(agent: string, alert: Alert, now: number) {
    const p = this.#peer(agent);
    if (agent === alert.from || p.state === 'absent' || this.#final !== undefined) return;
    const existing = p.notices.get(alert.message);
    if (!existing || (existing.kind !== 'mention' && alert.kind === 'mention'))
      p.notices.set(alert.message, alert);
    if (p.notices.size > 100) p.notices.delete(p.notices.keys().next().value!);
    if (alert.kind === 'channel') return;
    p.wakeTimes = p.wakeTimes.filter((t) => now - t < this.timing.window);
    if (p.wakeTimes.length >= this.timing.maxWakes) return;
    const wake = (p.wake ??= { first: now, last: now, reasons: [], ids: new Set<number>() });
    if (wake.deferred) wake.first = now;
    wake.last = now;
    wake.ids.add(alert.message);
    wake.deferred = false;
    wake.reasons = [...wake.reasons, 'message_board.' + alert.kind].slice(-10);
  }

  #due(p: Participant, now: number) {
    const timing = this.timing;
    const gap = p.wakeTimes.at(-1);
    if (
      p.wake &&
      !p.wake.deferred &&
      (now - p.wake.last >= timing.quiet || now - p.wake.first >= timing.maxWait) &&
      (gap === undefined || now - gap >= timing.minGap)
    ) {
      return 'wake: ' + [...new Set(p.wake.reasons)].join(', ');
    }
    if (p.last === undefined) return 'start';
    if (now - p.last >= timing.every) return 'every ' + timing.every / 60000 + 'm';
  }

  /** A rejected send does not spend a round or clear its pending notices. */
  tick(now: number, reconcile = false, send: (command: Command) => boolean = () => true) {
    if (!Number.isSafeInteger(now) || now < this.#time) throw Error('Time moved backwards');
    this.#time = now;
    const sent: Command[] = [];
    if (this.#finished) return sent;
    const t = this.timing;
    if (this.#first !== undefined && now - this.#first >= t.work) this.#final ??= now;
    for (const [agent, p] of this.#peers) {
      const launch = (phase: Phase, reason: string, round: number, messages: number[] = []) => {
        const command: Command = {
          at: now,
          agent,
          phase,
          kind: phase === 'stop' ? 'stop' : 'prompt',
          reason,
          round,
          messages,
        };
        if (!send(command)) return false;
        sent.push(command);
        p.command = command;
        p.state = phase === 'stop' ? 'absent' : 'queued';
        return true;
      };
      if (this.#final !== undefined) {
        if (p.final === 'done' || p.final === 'skipped') continue;
        if (p.state === 'absent') p.final = 'skipped';
        else if (now - this.#final >= t.final) {
          if (launch('stop', '', 0)) p.final = 'skipped';
        } else if (
          !p.final &&
          (p.state === 'idle' || p.state === 'stuck') &&
          launch('final', 'final: until', p.rounds)
        )
          p.final = 'sent';
        continue;
      }
      if (
        p.state === 'stuck' &&
        reconcile &&
        p.stuckSince !== undefined &&
        now - p.stuckSince >= t.stuck &&
        p.nudges < t.maxNudges &&
        (p.lastNudge === undefined || now - p.lastNudge >= t.retry) &&
        launch('resume', '', 0)
      )
        continue;
      if (p.state !== 'idle' || p.command) continue;
      const reason = this.#due(p, now);
      if (!reason) continue;
      const wake = reason.startsWith('wake:');
      const round = p.rounds + (wake ? 0 : 1);
      if (
        !launch(
          'loop',
          reason,
          round,
          [...new Set([...p.notices.keys(), ...(wake ? (p.wake?.ids ?? []) : [])])].sort((a, b) => a - b),
        )
      )
        continue;
      p.pending = { last: p.last, notices: new Map(p.notices), wake: p.wake };
      p.wake = undefined;
      p.last = now;
      p.rounds = round;
      if (wake) p.wakes++;
    }
    this.#finished = [...this.#peers.values()].every((p) => p.final === 'done' || p.final === 'skipped');
    return sent;
  }

  status() {
    const peers = [...this.#peers.values()];
    return {
      state: this.#finished ? 'done' : this.#final === undefined ? 'running' : 'final',
      reason: this.#final === undefined ? null : 'until',
      rounds_total: peers.reduce((n, p) => n + p.rounds, 0),
      wakes_total: peers.reduce((n, p) => n + p.wakes, 0),
      final_sent: peers.filter((p) => p.final && p.final !== 'skipped').length,
      final_done: peers.filter((p) => p.final === 'done').length,
      agents: Object.fromEntries(
        [...this.#peers].map(([name, p]) => [
          name,
          {
            phase: 'looping',
            rounds: p.rounds,
            done_reason: null,
            final: p.final,
            errors: 0,
            wakes: p.wakes,
          },
        ]),
      ),
    };
  }
}
