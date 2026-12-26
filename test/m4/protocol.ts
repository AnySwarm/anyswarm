import { setImmediate, setTimeout } from 'node:timers/promises';

// A fixed, finite broadcast. The verifier has no dependency on any implementation.
export const variants = ['A-message', 'B-reconciled', 'C-autonomous', 'C-controlled'] as const;
export const faults = ['clean', 'lost-reply', 'lost-turn', 'revoked'] as const;
export type Variant = (typeof variants)[number];
export type Fault = (typeof faults)[number];
export type Config = { readers: number; changes: number; permits: number; slowMs: number; trials: number };
export const defaults: Config = { readers: 4, changes: 100, permits: 2, slowMs: 2, trials: 1 };
export const pageSize = 16;
export const deadlineMs = 60_000;
export const turnMs = 10_000;
export const dispatchBudget = (c: Config) => c.readers * Math.ceil(c.changes / pageSize) + 1;

export function checkConfig(c: Config) {
  for (const [key, min, max] of [
    ['readers', 2, 32], ['changes', 1, 512], ['permits', 1, c.readers], ['slowMs', 0, 100], ['trials', 1, 5],
  ] as const) {
    if (!Number.isSafeInteger(c[key]) || c[key] < min || c[key] > max)
      throw Error('Expected ' + key + ' in [' + min + ', ' + max + ']');
  }
  if (c.readers * c.changes > 4096) throw Error('Use at most 4096 reader × change pairs per run');
}

export type Row = { reader: number; item: number; value: number };
export type Message = { kind: 'input'; item: number } | ({ kind: 'result' } & Row);
export type Turn = {
  reader: number;
  start: number;
  delayMs: number;
  end: number;
  page: number[];
  attempts: number[];
  event?: Fault;
  denied?: true;
};
export type Sample = {
  variant: Variant;
  fault: Fault;
  trial: number;
  config: Config;
  seeds: number[];
  rows: Row[];
  commitsMs: number[];
  turns: Turn[];
  leases: { allocated: number[]; released: number[] };
  timingMs: { ready: number; idle: number; closed: number; exported: number };
  bytes: { database: number; record: number | null };
  archive: null | {
    verdict: string; dispatches: number; commits: number; failedTurns: number; gaps: number;
    reportedReleased: boolean; outcome: string;
  };
};

// A lost turn is injected before the consumer has received any input. The
// scheduler sees normal worker failure. No acknowledgement was issued.
export const dropped = new Error('Injected loss before page read');
const replyLost = new Error('Injected loss after commit');
export const denied = new Error('Current write grant withdrawn');

type Actions = {
  read(): Promise<number[]>;
  write(row: Row): Promise<void>;
  revoke(): Promise<void>;
  ack(): Promise<void>;
};

// These hooks sit at the boundaries of each implementation. The same script
// and logical barriers run in all four variants. Nothing here schedules a retry
// of an entire turn or remembers which changes are due.
export class Probe {
  readonly origin = performance.now();
  readonly commitsMs: number[] = [];
  readonly turns: Turn[] = [];
  readonly leases = { allocated: [] as number[], released: [] as number[] };
  readonly timingMs = { ready: 0, idle: 0, closed: 0, exported: 0 };
  private injected = false;
  constructor(readonly config: Config, readonly fault: Fault) {}

  now() {
    return performance.now() - this.origin;
  }

  async consume(reader: number, io: Actions) {
    if (this.now() > deadlineMs || this.turns.length >= dispatchBudget(this.config)) throw Error('Work limit');
    const turn: Turn = { reader, start: this.now(), delayMs: 0, end: 0, page: [], attempts: [] };
    this.turns.push(turn);
    const inject = reader === 0 && !this.injected && this.fault !== 'clean';
    if (inject) this.injected = true;
    try {
      if (inject && this.fault === 'lost-turn') {
        turn.event = this.fault;
        throw dropped;
      }
      turn.page = await io.read();
      if (!turn.page.length) throw Error('Dispatched an empty page');
      if (reader === this.config.readers - 1 && this.config.slowMs) {
        const from = this.now();
        await setTimeout(this.config.slowMs);
        turn.delayMs = this.now() - from;
      } else await setImmediate();
      for (const item of turn.page) {
        const row = { reader, item, value: (reader + 1) * (item + 1) };
        const write = () => {
          turn.attempts.push(item);
          return io.write(row);
        };
        if (inject && item === 0 && this.fault === 'revoked') {
          // Revocation completes after read, before a single stale write attempt.
          await io.revoke();
          turn.event = this.fault;
          try {
            await write();
          } catch (error) {
            if (error !== denied && (error as { code?: string })?.code !== 'DENIED') throw error;
            turn.denied = true;
          }
          return;
        }
        try {
          await write();
          if (inject && item === 0 && this.fault === 'lost-reply') {
            turn.event = this.fault;
            throw replyLost;
          }
        } catch (error) {
          if (error !== replyLost) throw error;
          await write(); // same logical operation, exactly one retry
        }
      }
      await io.ack();
    } finally {
      turn.end = this.now();
      if (turn.end - turn.start > turnMs) throw Error('Turn limit');
    }
  }
}
