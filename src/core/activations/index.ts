import type { ActivationStatus } from '../../build/activations.js';
import { randomUUID } from 'node:crypto';
import type {
  Activation,
  Agent,
  AgentPort,
  Cause,
  Json,
  Medium,
  Page,
  RunRef,
  SafetyEnvelope,
  Sub,
  Subscription,
  Topic,
  Wake,
} from '../../contracts/sdk.js';
import type { Executor } from '../../contracts/ports.js';
import { reject, same } from '../../contracts/commands.js';
import { SubscriptionState, type Sources } from './subscriptions.js';

export interface SchedulerOptions extends Sources {
  run: RunRef;
  limits: SafetyEnvelope;
  executor(agent: Agent): Executor;
  port(agent: Agent, activation: Activation, cause: Cause, signal: AbortSignal): AgentPort;
  current(agent: Agent): boolean;
  receipt?(agent: Agent, turn: Activation, level: 'session' | 'client', received: boolean): void;
  requiresReceipt?(agent: Agent): boolean;
  inBudget?(): boolean;
  expired(): void;
  quiescent?(): void;
  transition?(
    kind: ActivationStatus['state'],
    agent: Agent,
    turn: Activation,
    dispatch: ActivationStatus['dispatch'],
  ): void;
  reconcileMs?: number;
  withStopPermit?(operation: () => Promise<boolean>): Promise<boolean>;
  checkpoint?(state: ScheduleCheckpoint): void;
}

const maxBurst = 64;

type Input = { kind: 'start' | 'input'; value: Json };
export type ScheduleCheckpoint = {
  dispatched: number;
  failed: number;
  members: {
    agent: Agent;
    last?: string;
    inputs: { cause: Input; retries: number; interrupted: boolean }[];
    subscriptions: ReturnType<SubscriptionState['checkpoint']>[];
  }[];
};
type Work = { retries?: number } & {
  ref: Activation;
  dispatch?: 'accepted' | 'rejected' | 'unknown';
  cause: Cause;
  source?: SubscriptionState;
  eligible?: () => boolean;
};
type Member = {
  agent: Agent;
  inputs: Work[];
  subscriptions: SubscriptionState[];
  last?: string;
};
interface Turn extends Work {
  agent: Agent;
  executor: Executor;
  abort: AbortController;
  deadlineAt: number;
  timeout?: NodeJS.Timeout;
  poll?: NodeJS.Timeout;
  unknown?: boolean;
  received?: boolean;
  required?: boolean;
  interrupting?: Promise<boolean>;
  interruptRequested?: boolean;
  stopPending?: boolean;
  pendingTerminal?: 'settled' | 'failed';
  earlyFinish?: 'settled' | 'failed';
}

// The membership ring and each member's reason ring rotate independently.
// Subscription backlog lives as cursors; it never allocates a queue node per write.
export class Scheduler {
  private readonly options: SchedulerOptions;
  // Ephemeral routing index. SubscriptionState remains the sole owner of progress.
  private readonly routes = new Map<string, Map<string, Set<SubscriptionState>>>();
  private subscriptionCount = 0;
  private readonly members = new Map<string, Member>();
  private readonly running = new Map<string, Turn>();
  private phase: 'preparing' | 'open' | 'closed' = 'preparing';
  private dispatched = 0;
  private failed = 0;
  private burst = 0;
  private scheduled = false;
  private idle = false;
  private timer?: NodeJS.Timeout;

  constructor(options: SchedulerOptions) {
    this.options = options;
  }

  private member(agent: Agent): Member {
    if (this.phase === 'closed') reject('CLOSING');
    if (agent?.kind !== 'agent') reject('INVALID');
    const { kind, id, run, generation } = agent;
    agent = Object.freeze({ kind, id, run, generation });
    if (run !== this.options.run.id || !this.options.current(agent)) reject('DENIED');
    let member = this.members.get(agent.id);
    if (member && !same(member.agent, agent)) reject('DENIED');
    if (!member) {
      member = { agent, inputs: [], subscriptions: [] };
      this.members.set(agent.id, member);
    }
    return member;
  }

  private activation(): Activation {
    return Object.freeze({ kind: 'activation', id: randomUUID(), run: this.options.run.id, generation: 1 });
  }

  private record(kind: ActivationStatus['state'], agent: Agent, work: Work) {
    const cause = work.cause;
    const dispatch = work.dispatch ?? (kind === 'queued' || kind === 'dispatched' ? 'pending' : 'unknown');
    this.options.emit('activation.' + kind, {
      subject: work.ref,
      actorId: agent.id,
      data: {
        dispatch,
        ...(cause.kind === 'change'
          ? {
              trigger: 'change',
              subscriptionId: cause.wake.subscription.id,
              mediumId: cause.wake.source.medium.id,
              topic: cause.wake.source.topic,
              through: cause.wake.through,
            }
          : { trigger: cause.kind }),
      },
    });
    this.options.transition?.(kind, agent, work.ref, dispatch);
  }

  // Pending automatic work borrows at most one slot per idle member.
  // If all slots are occupied its cursor can still contend for the next permit.
  private queued() {
    let queued = 0,
      eligible = 0;
    for (const { agent, inputs, subscriptions } of this.members.values()) {
      queued += inputs.length;
      if (this.phase === 'open' && !this.running.has(agent.id) && subscriptions.some(s => s.ready))
        eligible++;
    }
    return queued + Math.min(this.options.limits.maxQueue - queued, eligible);
  }

  state() {
    return {
      queued: this.queued(),
      running: this.running.size,
      dispatched: this.dispatched,
      failedActivations: this.failed,
      subscriptions: Array.from(this.members.values()).flatMap(m => m.subscriptions.map(s => s.state())),
      unknown: Array.from(this.running.values())
        .filter(t => t.unknown)
        .map(t => t.ref.id),
    };
  }

  checkpoint(): ScheduleCheckpoint {
    return {
      dispatched: this.dispatched,
      failed: this.failed,
      members: [...this.members.values()].map(m => {
        const turn = this.running.get(m.agent.id);
        const inputs = m.inputs.map(w => ({
          cause: w.cause as Input,
          retries: w.retries ?? 0,
          interrupted: false,
        }));
        if (turn && turn.cause.kind !== 'change')
          inputs.unshift({ cause: turn.cause, retries: turn.retries ?? 0, interrupted: true });
        return {
          agent: m.agent,
          last: m.last,
          inputs,
          subscriptions: m.subscriptions.map(s =>
            s.checkpoint(
              turn?.source === s && turn.cause.kind === 'change' && turn.cause.wake.after === s.state().acked,
            ),
          ),
        };
      }),
    };
  }

  restore(prior: ScheduleCheckpoint) {
    if (this.phase !== 'preparing' || this.members.size) reject('CONFLICT');
    this.dispatched = prior.dispatched;
    this.failed = prior.failed;
    for (const row of prior.members) {
      const member = this.member(row.agent);
      member.last = row.last;
      for (const item of row.inputs) {
        const retries = item.retries + Number(item.interrupted);
        const work = { ref: this.activation(), cause: item.cause, retries };
        if (retries > this.options.limits.maxRedeliveries) {
          this.record('cancelled', member.agent, work);
          continue;
        }
        member.inputs.push(work);
        this.record('queued', member.agent, work);
      }
      for (const saved of row.subscriptions) {
        const authority = this.options.version(member.agent, saved.source) ?? reject('DENIED');
        const s = new SubscriptionState(
          this.options,
          member.agent,
          { source: saved.source, after: saved.acked },
          authority,
          saved,
        );
        this.track(member, s);
        if (saved.interrupted) s.settled(s.window(), this.options.limits.maxRedeliveries);
      }
    }
  }

  private persist() {
    if (this.phase === 'open') this.options.checkpoint?.(this.checkpoint());
  }

  open() {
    if (this.phase !== 'preparing') reject('CONFLICT');
    this.phase = 'open';
    this.timer = setInterval(() => this.refresh(), this.options.reconcileMs ?? 100);
    this.refresh();
  }

  activate(
    agent: Agent,
    cause: Input,
    eligible?: () => boolean,
    admit?: (ref: Activation) => void,
  ): Activation {
    const member = this.member(agent);
    if (cause.kind !== 'start' && cause.kind !== 'input') reject('INVALID');
    if (this.queued() >= this.options.limits.maxQueue) reject('FULL');
    if (eligible && !eligible()) reject('DENIED');
    const work = {
      ref: this.activation(),
      cause: { kind: cause.kind, value: structuredClone(cause.value) },
      eligible,
    };
    admit?.(work.ref);
    // Reservation is trusted application code and can synchronously stop or
    // revoke this member. It must not append work to a detached queue.
    if (
      this.phase === 'closed' ||
      this.members.get(agent.id) !== member ||
      !this.options.current(agent) ||
      this.options.inBudget?.() === false
    )
      reject('CLOSING');
    member.inputs.push(work);
    this.record('queued', agent, work);
    this.schedule();
    return work.ref;
  }

  wakeOn(agent: Agent, spec: Subscription): Sub {
    const member = this.member(agent);
    if (spec?.source?.medium?.kind !== 'medium') reject('INVALID');
    const { kind, id, run, generation } = spec.source.medium;
    const snapshot: Subscription = {
      source: { medium: { kind, id, run, generation }, topic: spec.source.topic },
      after: spec.after,
    };
    const version = this.options.version(member.agent, snapshot.source) ?? reject('DENIED');
    if (this.subscriptionCount >= this.options.limits.maxSubscriptions) reject('FULL');
    const s = new SubscriptionState(this.options, member.agent, snapshot, version);
    this.track(member, s);
    this.schedule();
    return s.ref;
  }

  isIdle(agent: Agent) {
    const member = this.members.get(agent.id);
    return (
      this.options.current(agent) &&
      !this.running.has(agent.id) &&
      (!member || (!member.inputs.length && !member.subscriptions.some(s => s.ready)))
    );
  }

  /** Includes an interrupted turn until its executor confirms termination. */
  currentActivation(agent: Agent): Activation | null {
    const turn = this.running.get(agent.id);
    return turn && same(turn.agent, agent) ? turn.ref : null;
  }

  active(agent: Agent, x: Activation) {
    const t = this.running.get(agent.id);
    return (
      !!t &&
      same(t.ref, x) &&
      same(t.agent, agent) &&
      performance.now() < t.deadlineAt &&
      !t.earlyFinish &&
      !t.abort.signal.aborted &&
      this.phase === 'open' &&
      this.options.current(agent)
    );
  }

  changes(agent: Agent, x: Activation, wake: Wake, limit: number): Page {
    const turn = this.running.get(agent.id);
    if (!turn?.source || turn.cause.kind !== 'change' || !this.active(agent, x)) reject('DENIED');
    return turn.source.read(x, turn.cause.wake, wake, limit);
  }

  ack(agent: Agent, x: Activation, s: Sub, proof: string) {
    const turn = this.running.get(agent.id);
    if (!turn?.source || !this.active(agent, x)) reject('DENIED');
    turn.source.ack(x, s, proof);
    this.persist();
  }

  private checkInputs(member: Member) {
    member.inputs = member.inputs.filter(work => {
      if (!work.eligible || work.eligible()) return true;
      this.record('cancelled', member.agent, work);
      return false;
    });
  }

  private track(member: Member, subscription: SubscriptionState) {
    const { medium, topic } = subscription.source;
    const topics = this.routes.get(medium.id) ?? new Map<string, Set<SubscriptionState>>();
    const bucket = topics.get(topic) ?? new Set<SubscriptionState>();
    bucket.add(subscription);
    topics.set(topic, bucket);
    this.routes.set(medium.id, topics);
    this.subscriptionCount++;
    member.subscriptions.push(subscription);
  }

  private forget(subscription: SubscriptionState) {
    subscription.cancel();
    const { medium, topic } = subscription.source;
    const topics = this.routes.get(medium.id);
    const bucket = topics?.get(topic);
    if (topics && bucket?.delete(subscription)) {
      this.subscriptionCount--;
      if (!bucket.size) topics.delete(topic);
      if (!topics.size) this.routes.delete(medium.id);
    }
  }

  // Route a commit to its exact audience without scanning unrelated topics.
  // Missed hints still converge via the independent full reconciliation pass.
  notify(source: Topic) {
    if (this.phase === 'closed') return;
    const audience = this.routes.get(source.medium.id)?.get(source.topic);
    if (!audience) return;
    let ready = false;
    for (const subscription of audience) {
      if (!same(subscription.source.medium, source.medium)) continue;
      subscription.refresh();
      ready ||= subscription.ready;
    }
    if (ready) this.schedule();
  }

  refresh() {
    if (this.phase === 'closed') return;
    for (const member of this.members.values()) {
      if (!this.options.current(member.agent)) {
        this.remove(member);
        continue;
      }
      this.checkInputs(member);
      member.subscriptions = member.subscriptions.filter(s => {
        if (s.current()) return true;
        this.forget(s);
        return false;
      });
      for (const s of member.subscriptions) s.refresh();
    }
    this.schedule();
  }

  // Avoid dispatch inside a commit/permission mutation. Revalidate at the
  // actual dispatch boundary even if the change notification was lost.
  private schedule() {
    if (this.phase !== 'open' || this.scheduled) return;
    this.scheduled = true;
    const pump = () => {
      this.scheduled = false;
      this.pump();
    };
    // Fast local executors can continually enqueue microtasks. Periodically
    // return to Node so deadline timers and stop/control I/O get a turn.
    if (this.burst < maxBurst) queueMicrotask(pump);
    else
      setImmediate(() => {
        this.burst = 0;
        pump();
      });
  }

  private next(m: Member): Work | undefined {
    const reasons: (SubscriptionState | undefined)[] = [undefined, ...m.subscriptions];
    const last = m.last === undefined ? -1 : reasons.findIndex(s => (s?.ref.id ?? 'input') === m.last);
    for (let n = 1; n <= reasons.length; n++) {
      const reason = reasons[(last + n) % reasons.length];
      if (!reason) {
        if (!m.inputs.length) continue;
        m.last = 'input';
        return m.inputs.shift();
      }
      if (!reason.ready || !reason.current()) continue;
      reason.refresh();
      if (!reason.ready) continue;
      m.last = reason.ref.id;
      const work: Work = {
        ref: this.activation(),
        source: reason,
        cause: { kind: 'change', wake: reason.window() },
      };
      this.record('queued', m.agent, work);
      return work;
    }
  }

  private pump() {
    if (this.phase !== 'open') return;
    const { maxConcurrent, maxActivations } = this.options.limits;
    // Iterate a snapshot: moving a winner to the end of a live Map iterator
    // would revisit it in this same pass.
    for (const member of [...this.members.values()]) {
      if (this.phase !== 'open' || this.running.size >= maxConcurrent || this.dispatched >= maxActivations)
        break;
      if (this.burst >= maxBurst) {
        this.schedule();
        break;
      }
      const agent = member.agent;
      if (this.running.has(agent.id)) continue;
      if (!this.options.current(agent)) {
        this.remove(member);
        continue;
      }
      this.checkInputs(member);
      if (this.options.inBudget?.() === false) return;
      const work = this.next(member);
      if (!work) continue;
      this.members.delete(agent.id);
      this.members.set(agent.id, member);
      this.idle = false;
      const turn: Turn = {
        ...work,
        agent,
        executor: this.options.executor(agent),
        abort: new AbortController(),
        deadlineAt: performance.now() + this.options.limits.turnMs,
      };
      this.running.set(agent.id, turn);
      this.dispatched++;
      this.burst++;
      this.persist();
      if (this.phase !== 'open') return;
      this.record('dispatched', agent, work);
      void this.dispatch(turn);
    }
    if (this.phase !== 'open' || this.running.size) return;
    if (this.queued() && this.dispatched >= maxActivations) this.options.expired();
    else if (!this.idle && !this.queued()) {
      this.idle = true;
      this.options.quiescent?.();
    }
  }

  private async dispatch(t: Turn) {
    const { agent, ref, cause, executor, abort } = t;
    t.timeout = setTimeout(() => {
      void this.interrupt(t);
    }, Math.max(1, Math.ceil(t.deadlineAt - performance.now())));
    try {
      const port = this.options.port(agent, ref, structuredClone(cause), abort.signal);
      t.required = this.options.requiresReceipt?.(agent);
      const level = executor.inputReceipt;
      if (level) this.options.receipt?.(agent, ref, level, false);
      if (this.options.inBudget?.() === false || performance.now() >= t.deadlineAt) {
        t.dispatch = 'rejected';
        return this.finish(t, 'cancelled');
      }
      const reply = await executor.dispatch(
        ref,
        agent,
        structuredClone(cause),
        port,
        abort.signal,
        status => {
          if (status !== 'settled' && status !== 'failed') return;
          // Hold terminal callbacks while an explicit interrupt is pending.
          // The stop result decides whether this was cancellation or a normal
          // terminal outcome observed during the stop attempt.
          if (t.stopPending) {
            t.pendingTerminal ??= status;
            return;
          }
          // A fast executor can settle inline before its admission promise resolves.
          // Fence the port immediately but order the receipt before settlement.
          if (!t.dispatch) {
            t.earlyFinish ??= status;
            t.abort.abort();
          } else this.finish(t, status);
        },
        observed => {
          if (level && this.live(t) && !abort.signal.aborted && same(observed, ref)) {
            t.received = true;
            this.options.receipt?.(agent, ref, level, true);
          }
        },
      );
      if (!this.live(t)) return;
      if (reply === 'rejected' && !t.earlyFinish && !t.received) {
        t.dispatch = 'rejected';
        return this.finish(t, 'failed');
      }
      if (reply === 'accepted' && !t.unknown) {
        t.dispatch = 'accepted';
        this.record('accepted', agent, t);
      } else this.unknown(t);
    } catch {
      this.unknown(t);
    }
    if (t.earlyFinish) return this.finish(t, t.earlyFinish);
    await this.poll(t);
  }

  private live(t: Turn) {
    return this.running.get(t.agent.id) === t;
  }

  private async poll(t: Turn) {
    if (!this.live(t) || this.phase !== 'open') return;
    try {
      const status = await t.executor.status(t.ref);
      if (status === 'settled' || status === 'failed') {
        if (t.stopPending) {
          t.pendingTerminal ??= status;
          return;
        }
        return this.finish(t, status);
      }
      if (status !== 'busy') this.unknown(t);
    } catch {
      this.unknown(t);
    }
    if (this.live(t) && this.phase === 'open' && !t.stopPending)
      t.poll = setTimeout(() => {
        void this.poll(t);
      }, 10);
  }

  private unknown(t: Turn) {
    if (!this.live(t) || t.unknown) return;
    t.unknown = true;
    t.dispatch ??= 'unknown';
    t.abort.abort();
    // Abort handlers may synchronously finish this exact turn and free its slot.
    if (!this.live(t)) return;
    this.record('unknown', t.agent, t);
  }

  private interrupt(t: Turn): Promise<boolean> {
    if (!this.live(t)) return Promise.resolve(true);
    if (t.earlyFinish) {
      this.finish(t, t.earlyFinish);
      return Promise.resolve(true);
    }
    // Fence synchronously, even if another Run occupies the Host's stop capacity.
    // Mark the intent before aborting because abort handlers may report failure inline.
    t.interruptRequested = true;
    t.stopPending = true;
    t.abort.abort();
    if (t.interrupting) return t.interrupting;
    const attempt = async () => {
      if (!this.live(t)) return true; // Settled while waiting for a permit.
      try {
        const result = await t.executor.interrupt(t.ref, { requestId: 'interrupt-' + randomUUID() });
        t.stopPending = false;
        if (result === 'stopped') {
          this.finish(t, 'cancelled');
          return true;
        }
        if (t.pendingTerminal) {
          this.finish(t, t.pendingTerminal);
          return false;
        }
      } catch {
        /* an interrupt request alone cannot release a permit */
        t.stopPending = false;
        if (t.pendingTerminal) {
          this.finish(t, t.pendingTerminal);
          return false;
        }
      }
      this.unknown(t);
      return !this.live(t);
    };
    const pending = this.options.withStopPermit ? this.options.withStopPermit(attempt) : attempt();
    return (t.interrupting = pending.finally(() => {
      t.interrupting = undefined;
    }));
  }

  private finish(t: Turn, status: 'settled' | 'failed' | 'cancelled') {
    if (!this.live(t)) return;
    clearTimeout(t.timeout);
    clearTimeout(t.poll);
    this.running.delete(t.agent.id);
    t.abort.abort();
    // A local executor can finish before Node services the interrupt timer.
    if (status === 'settled' && (this.options.inBudget?.() === false || performance.now() >= t.deadlineAt))
      status = 'cancelled';
    if (status === 'settled' && !t.received && t.required) status = 'failed';
    if (status === 'failed') this.failed++;
    this.record(status, t.agent, t);
    if (t.cause.kind === 'change') t.source?.settled(t.cause.wake, this.options.limits.maxRedeliveries);
    this.persist();
    // Re-read the source before requeuing even if no notification arrived.
    this.refresh();
  }

  private remove(m: Member) {
    this.members.delete(m.agent.id);
    for (const s of m.subscriptions) this.forget(s);
    for (const work of m.inputs) this.record('cancelled', m.agent, work);
  }

  async stop(target: Agent | Medium | Sub | Activation): Promise<boolean> {
    if (target.run !== this.options.run.id) reject('DENIED');
    for (const m of this.members.values()) {
      if (same(target, m.agent)) this.remove(m);
      else if (target.kind === 'activation') {
        m.inputs = m.inputs.filter(work => {
          if (!same(work.ref, target)) return true;
          this.record('cancelled', m.agent, work);
          return false;
        });
      } else {
        m.subscriptions = m.subscriptions.filter(s => {
          if (!same(s.ref, target) && !same(s.source.medium, target)) return true;
          this.forget(s);
          return false;
        });
      }
    }
    this.schedule();
    for (const turn of this.running.values()) {
      if (same(turn.agent, target) || same(turn.ref, target)) return this.interrupt(turn);
    }
    return true;
  }

  unconfirmedStopped(agent: Agent) {
    const t = this.running.get(agent.id);
    if (t && same(t.agent, agent)) this.unknown(t);
  }

  confirmedStopped(agent: Agent) {
    const t = this.running.get(agent.id);
    if (t && same(t.agent, agent)) this.finish(t, 'cancelled');
  }

  close() {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    clearInterval(this.timer);
    for (const member of this.members.values()) this.remove(member);
    for (const t of this.running.values()) {
      clearTimeout(t.timeout);
      clearTimeout(t.poll);
      t.abort.abort();
    }
  }
}
