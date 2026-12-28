export type Admission = { slot: string; request: string; account: string; generation: number; admittedAt: number };

/** The authorization time belongs to the identity. Reconnecting that identity
 * does not request a second admission or restart its shared run clock. */
export class RunClock {
  readonly end: number;
  readonly refreshUntil: number;
  readonly #admissions = new Map<string, Admission>();
  readonly #generations = new Map<string, number>();
  constructor(
    readonly started: number,
    readonly duration: number,
  ) {
    if (![started, duration].every(Number.isSafeInteger) || started < 0 || duration < 0)
      throw Error('Invalid run clock');
    this.end = started + duration;
    this.refreshUntil = started + Math.max(0, duration - 900_000);
  }
  canAdmit(now: number) {
    return now < this.refreshUntil;
  }
  admit(slot: string, request: string, at: number) {
    const key = JSON.stringify([slot, request]);
    const previous = this.#admissions.get(key);
    if (previous) return previous;
    if (!this.canAdmit(at)) return;
    const generation = (this.#generations.get(slot) ?? 1) + 1;
    const accepted = { slot, request, generation, account: slot + '-g' + generation, admittedAt: at };
    this.#admissions.set(key, accepted);
    this.#generations.set(slot, generation);
    return accepted;
  }
  mayConnect(identity: Admission, _now: number) {
    return this.canAdmit(identity.admittedAt);
  }
  kickoffTimes(members: number) {
    if (!Number.isSafeInteger(members) || members < 1) throw Error('Invalid member count');
    let elapsed = 0;
    return Array.from({ length: members }, (_, i) => {
      const at = elapsed;
      if (i < members - 1) elapsed += at < 3_600_000 ? 30_000 : 3_000;
      return this.started + at;
    });
  }
  reminders(ticks: readonly number[]) {
    const sent = new Set<string>(),
      result: Array<{ at: number; title: string; kind: string; noRefresh: boolean }> = [];
    for (const now of ticks)
      for (const [left, title] of [
        [900_000, 'landing'],
        [300_000, 'final'],
      ] as const) {
        if (this.duration <= left || now < this.end - left || sent.has(title)) continue;
        sent.add(title);
        result.push({ at: now, title, kind: 'FACT', noRefresh: title === 'landing' && now >= this.refreshUntil });
      }
    return result;
  }
}

export type WorkerStatus = { account: string; inTurn: boolean; pending: number; retired: boolean; idleMs: number };
export class SkillPolicy {
  readonly #enabled = new Set<string>();
  readonly #idleLast = new Map<string, number>();
  readonly #noteBaseline = new Map<string, number>();
  readonly #asked = new Set<string>();
  #poll = 60_000;
  constructor(config:{deadline?:boolean;idleWatchdog?:boolean;publishNudge?:boolean}={}){
    if(config.deadline!==false)this.#enabled.add('deadline');
    if(config.idleWatchdog!==false)this.#enabled.add('idle_watchdog');
    if(config.publishNudge!==false)this.#enabled.add('publish_nudge');
  }
  installed(){return[...this.#enabled];}
  deadlines(clock:RunClock,ticks:readonly number[]){return this.#enabled.has('deadline')?clock.reminders(ticks):[];}
  begin(account: string, _now: number, newestNote: number) {
    this.#noteBaseline.set(account, newestNote);
    this.#asked.delete(account);
  }
  turn(account: string, newestNote: number) {
    this.#noteBaseline.set(account, newestNote);
  }
  idle(now: number, members: readonly WorkerStatus[]) {
    if(!this.#enabled.has('idle_watchdog'))return[];
    if (now < this.#poll) return [];
    this.#poll = (Math.floor(now / 60_000) + 1) * 60_000;
    const targets: string[] = [];
    for (const member of members) {
      if (member.retired || member.inTurn || member.idleMs < 600_000) continue;
      if (now - (this.#idleLast.get(member.account) ?? -600_000) < 600_000) continue;
      this.#idleLast.set(member.account, now);
      if (member.pending === 0) targets.push(member.account);
    }
    return targets;
  }
  ended(account: string, newestNote: number, reason: string | undefined, inTurn: boolean, pending: number) {
    if(!this.#enabled.has('publish_nudge'))return false;
    if (reason !== undefined && reason !== 'end_turn') return false;
    if (this.#asked.delete(account)) {
      this.#noteBaseline.set(account, newestNote);
      return false;
    }
    if (inTurn || pending) return false;
    const before = this.#noteBaseline.get(account) ?? 0;
    this.#noteBaseline.set(account, newestNote);
    if (newestNote > before) return false;
    this.#asked.add(account);
    return true;
  }
}
