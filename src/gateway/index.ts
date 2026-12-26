import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { scriptExecutor } from '../adapters/index.js';
import type { AgentPort, Json, Request } from '../contracts/sdk.js';
import type { Executor } from '../contracts/ports.js';
import { copyRoute, encode, send, type Route, type Resolution } from './transport.js';
export type { Route, Resolution } from './transport.js';

export interface GatewayOptions {
  routes: Readonly<Record<string, Route>>;
  maxConcurrent: number;
  maxConcurrentPerRun: number;
  maxQueued: number;
  maxQueuedPerRun: number;
  maxUnits: number;
  maxUnitsPerRun: number;
  /** Lifetime bound on unique admitted requests, including cancelled ones. */
  maxOperations: number;
  /** End-to-end request deadline including any queue wait. */
  timeoutMs: number;
  /** Per request and per response. Default 256 KiB. */
  maxBytes?: number;
  /** Number of observations retained for polling. Default 1,024. */
  window?: number;
}

export interface ModelResult {
  operationId: string;
  value: Json;
  units: number | null;
}

export interface ModelClient {
  request(alias: string, body: Readonly<Record<string, Json>>, request: Request): Promise<ModelResult>;
}

export type ModelScript = (port: AgentPort, model: ModelClient, signal: AbortSignal) => unknown;
export type GatewayCode =
  'INVALID' | 'DENIED' | 'CLOSED' | 'CONFLICT' | 'FULL' | 'BUDGET' | 'CANCELLED' | 'EXPIRED' | 'UNKNOWN' | 'RECORDED';
export type ModelFailure = Error & { code: GatewayCode; operationId?: string };
export type OperationState =
  'queued' | 'running' | 'unknown' | 'cancelled' | 'rejected' | 'unmetered' | 'settled' | 'notStarted';

export interface GatewayEvent {
  seq: number;
  operationId: string;
  runId: string;
  agentId: string;
  activationId: string;
  state: OperationState;
  /** Monotonic elapsed time within this deployment. */
  atMs: number;
  /** Measured usage. Null means no trustworthy measurement. */
  units: number | null;
  reserveUnits: number;
  reason?: GatewayCode;
}

export interface Usage {
  queued: number;
  running: number;
  unknown: number;
  peakHeld: number;
  dispatched: number;
  reservedUnits: number;
  chargedUnits: number;
  unmetered: number;
}

export interface GatewaySnapshot {
  cursor: number;
  closed: boolean;
  breached: boolean;
  operations: number;
  refused: number;
  totals: Usage;
  runs: readonly (Usage & { runId: string })[];
  blindSpots: readonly string[];
}

export interface GatewayView {
  snapshot(): GatewaySnapshot;
  lookup(operationId: string): GatewayEvent | undefined;
  changes(after: number): { cursor: number; omitted: number; events: readonly GatewayEvent[] };
}

export interface ModelGateway {
  readonly view: GatewayView;
  /** Optional per-profile alias restriction. The deployment selects this list, never the tool payload. */
  executor(script: ModelScript, options?: { aliases: readonly string[] }): Executor;
  cancel(operationId: string): boolean;
  reconcile(operationId: string): Promise<GatewayEvent>;
  close(): void;
}

function usage(): Usage {
  return {
    queued: 0,
    running: 0,
    unknown: 0,
    peakHeld: 0,
    dispatched: 0,
    reservedUnits: 0,
    chargedUnits: 0,
    unmetered: 0,
  };
}

function failure(code: GatewayCode, operationId?: string): ModelFailure {
  return Object.assign(new Error(code), { code, operationId });
}

function valid(n: number, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(n) || n < 1 || n > maximum) throw new TypeError('Invalid gateway limit');
  return n;
}

type Account = { runId: string; usage: Usage; queue: Entry[] };
type Delivery = {
  body: string;
  reply: PromiseWithResolvers<ModelResult>;
  abort: AbortController;
  deadline: number;
  scope: AbortSignal;
  detach(): void;
};
type Entry = {
  operationId: string;
  digest: string;
  agentId: string;
  activationId: string;
  run: Account;
  route: Readonly<Route>;
  event: GatewayEvent;
  delivery?: Delivery;
  probe?: Promise<GatewayEvent>;
};

/**
 * One explicit, trusted, in-process pool for all participating Hosts and aliases.
 * Only the pool has control methods. A script gets a scope tied to its actual turn.
 */
export function createModelGateway(options: GatewayOptions): ModelGateway {
  const concurrent = valid(options.maxConcurrent);
  const perRun = valid(options.maxConcurrentPerRun, concurrent);
  const queue = valid(options.maxQueued);
  const runQueue = valid(options.maxQueuedPerRun, queue);
  const budget = valid(options.maxUnits);
  const runBudget = valid(options.maxUnitsPerRun, budget);
  const lifetime = valid(options.maxOperations);
  const timeout = valid(options.timeoutMs, 2_147_483_647);
  const bytes = valid(options.maxBytes ?? 262_144);
  const window = valid(options.window ?? 1_024);
  const routes = new Map<string, Readonly<Route>>();
  for (const [alias, input] of Object.entries(options.routes)) {
    if (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(alias)) throw new TypeError('Invalid model alias');
    const route = copyRoute(input);
    valid(route.reserveUnits, runBudget);
    routes.set(alias, route);
  }
  if (!routes.size) throw new TypeError('Empty model pool');

  const totals = usage();
  const runs = new Map<string, Account>();
  const ready = new Set<Account>();
  const operations = new Map<string, Entry>();
  const requests = new Map<string, Entry>();
  const events: GatewayEvent[] = [];
  let seq = 0;
  let refused = 0;
  let closed = false;
  let breached = false;
  let previous: Account | undefined;
  const started = performance.now();

  function record(e: Entry, state: OperationState, units: number | null = null, reason?: GatewayCode) {
    e.event = {
      seq: ++seq,
      operationId: e.operationId,
      runId: e.run.runId,
      agentId: e.agentId,
      activationId: e.activationId,
      state,
      atMs: performance.now() - started,
      units,
      reserveUnits: e.route.reserveUnits,
      ...(reason ? { reason } : {}),
    };
    events.push(e.event);
    if (events.length > window) events.shift();
  }

  const view: GatewayView = Object.freeze({
    snapshot: () => ({
      cursor: seq,
      closed,
      breached,
      refused,
      operations: operations.size,
      totals: { ...totals },
      runs: Array.from(runs.values(), r => ({ runId: r.runId, ...r.usage })),
      blindSpots: [
        'Other pools, processes and direct model calls',
        'Provider billing and undeclared usage',
        'In-memory accounting ends with the gateway process',
      ],
    }),
    lookup: (operationId: string) => structuredClone(operations.get(operationId)?.event),
    changes(after: number) {
      if (!Number.isSafeInteger(after) || after < 0 || after > seq) throw failure('INVALID');
      return {
        cursor: seq,
        omitted: Math.max(0, seq - events.length - after),
        events: structuredClone(events.slice(Math.max(0, after - (seq - events.length)))),
      };
    },
  });

  function observeUsage(e: Entry, mutate: (u: Usage) => void) {
    mutate(totals);
    mutate(e.run.usage);
  }

  function removeQueued(e: Entry) {
    const run = e.run;
    run.queue.splice(run.queue.indexOf(e), 1);
    if (!run.queue.length) ready.delete(run);
    observeUsage(e, u => u.queued--);
  }

  function detach(e: Entry) {
    const d = e.delivery!;
    e.delivery = undefined;
    d.detach();
    return d;
  }

  // Abort is a local event. A sent call keeps both its slot and reservation
  // until independent confirmation. Only an unsent item can be dropped outright.
  function cancel(e: Entry, reason: 'CANCELLED' | 'EXPIRED') {
    if (!e.delivery) return false;
    const d = detach(e);
    if (e.event.state === 'queued') {
      removeQueued(e);
      record(e, 'cancelled', null, reason);
      d.reply.reject(failure(reason, e.operationId));
    } else {
      observeUsage(e, u => {
        u.running--;
        u.unknown++;
      });
      record(e, 'unknown', null, reason);
      d.reply.reject(failure('UNKNOWN', e.operationId));
      d.abort.abort();
    }
    return true;
  }

  function settle(e: Entry, units: number | null, absent = false) {
    const prior = e.event.state;
    const reserve = e.route.reserveUnits;
    if (units !== null && (units > reserve || !Number.isSafeInteger(totals.chargedUnits + units))) {
      breached = true;
      if (!Number.isSafeInteger(totals.chargedUnits + units)) units = null;
    }
    observeUsage(e, u => {
      if (prior === 'running') u.running--;
      if (prior === 'unknown') u.unknown--;
      if (prior === 'unmetered') u.unmetered--;
      if (units === null) u.unmetered++;
      else {
        u.reservedUnits -= reserve;
        u.chargedUnits += units;
      }
    });
    record(e, absent ? 'notStarted' : units === null ? 'unmetered' : 'settled', units);
    drain();
  }

  function launch(e: Entry) {
    const d = e.delivery!;
    if (d.scope.aborted) {
      cancel(e, 'CANCELLED');
      return;
    }
    removeQueued(e);
    if (performance.now() >= d.deadline) {
      record(e, 'cancelled', null, 'EXPIRED');
      detach(e).reply.reject(failure('EXPIRED', e.operationId));
      return;
    }
    const cost = e.route.reserveUnits;
    const u = e.run.usage;
    if (
      breached ||
      cost > budget - totals.chargedUnits - totals.reservedUnits ||
      cost > runBudget - u.chargedUnits - u.reservedUnits
    ) {
      record(e, 'rejected', null, 'BUDGET');
      detach(e).reply.reject(failure('BUDGET', e.operationId));
      return;
    }
    observeUsage(e, counts => {
      counts.running++;
      counts.dispatched++;
      counts.reservedUnits += cost;
      counts.peakHeld = Math.max(counts.peakHeld, counts.running + counts.unknown);
    });
    previous = e.run;
    record(e, 'running');
    void send(e.route, d.body, e.operationId, d.abort.signal, bytes).then(
      ({ value, units }) => {
        if (!e.delivery) return;
        if (performance.now() >= d.deadline) {
          cancel(e, 'EXPIRED');
          return;
        }
        detach(e);
        settle(e, units);
        d.reply.resolve({ value, units, operationId: e.operationId });
      },
      () => {
        if (!e.delivery) return;
        detach(e);
        observeUsage(e, counts => {
          counts.running--;
          counts.unknown++;
        });
        record(e, 'unknown', null, 'UNKNOWN');
        d.reply.reject(failure('UNKNOWN', e.operationId));
      },
    );
  }

  // FIFO within a Run. Rotate only after a grant, including when the last
  // recipient refilled an empty queue before a competing Run arrived.
  function drain() {
    while (!closed && ready.size && totals.running + totals.unknown < concurrent) {
      if (previous && ready.delete(previous)) ready.add(previous);
      let next: Account | undefined;
      for (const candidate of ready) {
        if (candidate.usage.running + candidate.usage.unknown >= perRun) continue;
        next = candidate;
        break;
      }
      if (!next) return;
      ready.delete(next);
      if (next.queue.length > 1) ready.add(next);
      launch(next.queue[0]);
    }
  }

  function submit(
    port: AgentPort,
    signal: AbortSignal,
    alias: string,
    input: Readonly<Record<string, Json>>,
    req: Request,
  ) {
    if (closed || signal.aborted) throw failure('CLOSED');
    const route = routes.get(alias);
    if (!route || typeof req?.requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(req.requestId))
      throw failure('INVALID');
    let body: string;
    try {
      body = encode(route, input, bytes);
    } catch {
      throw failure('INVALID');
    }
    if (closed || signal.aborted) throw failure('CLOSED');
    const { self, activation } = port;
    const key = JSON.stringify([self.run, self.id, self.generation, req.requestId]);
    const digest = createHash('sha256')
      .update(JSON.stringify([alias, body]))
      .digest('hex');
    const prior = requests.get(key);
    if (prior) {
      if (prior.digest !== digest) throw failure('CONFLICT', prior.operationId);
      if (!prior.delivery) throw failure('RECORDED', prior.operationId);
      return prior.delivery.reply.promise;
    }
    const account = runs.get(self.run) ?? { runId: self.run, usage: usage(), queue: [] as Entry[] };
    const room = totals.running + totals.unknown < concurrent && account.usage.running + account.usage.unknown < perRun;
    if (breached) throw failure('BUDGET');
    if (operations.size >= lifetime || (!room && (totals.queued >= queue || account.queue.length >= runQueue)))
      throw failure('FULL');

    const operationId = randomUUID();
    const reply = Promise.withResolvers<ModelResult>();
    const deadline = performance.now() + timeout;
    const abandon = () => cancel(entry, 'CANCELLED');
    const timer = setTimeout(() => cancel(entry, 'EXPIRED'), timeout);
    const entry: Entry = {
      operationId,
      digest,
      agentId: self.id,
      activationId: activation.id,
      run: account,
      route,
      event: undefined!,
      delivery: {
        body,
        reply,
        deadline,
        scope: signal,
        abort: new AbortController(),
        detach() {
          clearTimeout(timer);
          listener[Symbol.dispose]();
        },
      },
    };
    // A script may stop propagation of its own abort events. Control-plane
    // teardown still owns this listener, including for an unawaited request.
    const listener = addAbortListener(signal, abandon);
    operations.set(operationId, entry);
    requests.set(key, entry);
    runs.set(self.run, account);
    account.queue.push(entry);
    ready.add(account);
    observeUsage(entry, counts => counts.queued++);
    record(entry, 'queued');
    drain();
    return reply.promise;
  }

  async function reconcile(operationId: string): Promise<GatewayEvent> {
    const e = operations.get(operationId);
    if (!e) throw failure('INVALID');
    const resolve = e.route.resolve;
    if (!resolve || (e.event.state !== 'unknown' && e.event.state !== 'unmetered')) return { ...e.event };
    if (!e.probe) {
      const abort = new AbortController();
      const deadline = performance.now() + timeout;
      const exhausted = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => {
        abort.abort();
        exhausted.resolve(undefined);
      }, timeout);
      e.probe = Promise.race([Promise.resolve().then(() => resolve(operationId, abort.signal)), exhausted.promise])
        .then(proof => {
          // A synchronous part of a trusted resolver can block the timer.
          // Check the deadline at the exact point the evidence would be used.
          const state = proof?.state;
          const units = proof?.state === 'finished' ? proof.units : undefined;
          if (proof?.operationId === operationId && !abort.signal.aborted && performance.now() < deadline) {
            if (state === 'notStarted' && e.event.state === 'unknown') settle(e, 0, true);
            else if (
              state === 'finished' &&
              (units === null || (typeof units === 'number' && Number.isSafeInteger(units) && units >= 0))
            )
              settle(e, units);
          }
          return e.event;
        })
        .catch(() => e.event)
        .finally(() => {
          clearTimeout(timer);
          e.probe = undefined;
        });
    }
    return { ...(await e.probe) };
  }

  function executor(script: ModelScript, options?: { aliases: readonly string[] }): Executor {
    const allowed = new Set(options === undefined ? routes.keys() : options.aliases);
    for (const key of allowed) if (!routes.has(key)) throw failure('INVALID');
    const inner = scriptExecutor(async (port, signal) => {
      const owner = new AbortController();
      const scope = AbortSignal.any([owner.signal, signal]);
      const client: ModelClient = Object.freeze({
        async request(alias: string, input: Readonly<Record<string, Json>>, req: Request) {
          let pending: Promise<ModelResult>;
          try {
            if (!allowed.has(alias)) throw failure('DENIED');
            pending = submit(port, scope, alias, input, req);
          } catch (error) {
            refused++;
            throw error;
          }
          return structuredClone(await pending);
        },
      });
      try {
        return await script(port, client, AbortSignal.any([scope]));
      } finally {
        owner.abort();
      }
    });
    // The script stops with its Host, but an upstream model request can outlive
    // both the process and this in-memory ledger. Do not inherit processLocal
    // or let a durable workspace provider imply safe replay of a model call.
    const { open, dispatch, status, interrupt, stop } = inner;
    return Object.freeze({ open, dispatch, status, interrupt, stop, nonRecoverable: true });
  }

  return Object.freeze({
    view,
    executor,
    reconcile,
    cancel(operationId: string) {
      const entry = operations.get(operationId);
      return !!entry && cancel(entry, 'CANCELLED');
    },
    close() {
      closed = true;
      for (const entry of operations.values()) cancel(entry, 'CANCELLED');
    },
  });
}
