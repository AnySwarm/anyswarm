import { Operations } from './operations.js';
import type { Journal } from '../recovery/journal.js';
import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { commandCode } from '../../contracts/commands.js';
import { Recorder } from '../../analysis/recorder.js';
import type {
  Activation,
  Agent,
  Controller,
  Handle,
  Json,
  Medium,
  Program,
  Report,
  Request,
  RunRef,
  Setup,
  StopReceipt,
  Target,
  Topic,
} from '../../contracts/sdk.js';
import type { ChangeRef } from '../../contracts/ports.js';
import { Media } from '../../media/index.js';
import type { effectiveLimits } from '../../contracts/limits.js';
import type { Deployment } from './capacity.js';
import { Scheduler } from '../activations/index.js';
import { Bindings } from '../bindings/index.js';
import { check, Commands, same } from './commands.js';
import { agentPort, lookup, programPort, type Environment } from './program.js';
import { policyHost, type PolicyHost } from '../../contracts/policy.js';
import { PolicyRun } from './policy.js';
import { Resources } from './resources.js';

async function bounded<T>(pending: Promise<T>, ms: number): Promise<T | undefined> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<undefined>(resolve => {
        timeout = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export function supervise<I extends Json>(
  options: Deployment,
  program: Program<I> | undefined,
  input: I,
  limits: ReturnType<typeof effectiveLimits>,
  run: RunRef,
  directory?: string,
  journal?: Journal,
): Handle {
  const abort = new AbortController();
  const { cleanupMs, retention, reconcileMs, pageBytes, pageItems } = limits;
  const commands = new Commands();
  const effects = new Set<string>();
  const operations = new Operations();
  const mounts: Environment['mounts'] = new Map();
  const done = Promise.withResolvers<Report>();
  const opened = Promise.withResolvers<boolean>();
  let author: PolicyRun | undefined;
  const managed = { ...options.managed };
  const attached = { ...options.attached };
  let decision: { outcome: Report['outcome']; value: Json; changeId?: string } | undefined;
  let first: ChangeRef | undefined;
  let report: Report | undefined;
  let deadline: NodeJS.Timeout;
  // The policy clock can be virtual. A timer may also be starved by local
  // Promise chains. Fence synchronously, then close outside any transaction.
  const remainingMs = journal ? Math.max(0, journal.image.deadlineAt - Date.now()) : limits.deadlineMs;
  const deadlineAt = performance.now() + remainingMs;
  let expiryQueued = false;
  function inBudget() {
    if (performance.now() < deadlineAt) return true;
    if (!expiryQueued && !decision) {
      expiryQueued = true;
      queueMicrotask(() => close('expired', { reason: 'deadlineMs' }));
    }
    return false;
  }
  let quiescent = false;
  let reconciling: Promise<Report> | undefined;
  const receipts = new Map<string, NonNullable<Report['receipts']>[number]>();
  const activities = new Map<string, { state: string; dispatch: string }>();
  const recorder: Recorder = new Recorder(run, limits, {
    epoch: journal?.image.epoch,
    window: options.window,
    policy: { cleanupMs, retention, reconcileMs, pageBytes, pageItems },
    programVersion: options.version ?? 'unversioned',
    blindSpots: ['external effects', 'model costs', 'process isolation'],
    state: target => {
      if (target.kind === 'agent') {
        const m = resources.members.get(target.id);
        check(m && same(target, m.ref));
        return {
          ready: m.ready && !m.retiring,
          stopped: m.stopped,
          released: m.released,
          activation: scheduler.currentActivation(m.ref),
        } as Json;
      }
      if (target.kind === 'activation') return activities.get(target.id) ?? { state: 'unknown', dispatch: 'unknown' };
      if (target.kind === 'medium') {
        const mount = mounts.get(target.id);
        check(mount && same(mount.ref, target));
        return { closed: mount.closed, disconnected: mount.disconnected } as Json;
      }
      if (target.kind === 'subscription') {
        return scheduler.state().subscriptions.find(s => s.id === target.id) ?? ({ status: 'cancelled' } as Json);
      }
      return {
        phase: env.phase,
        limits,
        blindSpots: recorder.blindSpots,
        quiescent,
        ...scheduler.state(),
        members: [...resources.members.values()].map(m => ({
          ...m.ref,
          ready: m.ready && !m.retiring,
          released: m.released,
          activation: scheduler.currentActivation(m.ref),
        })),
      } as Json;
    },
  });
  const emit = recorder.emit.bind(recorder);
  const media = new Media({
    path: directory && join(directory, 'media.sqlite'),
    runId: run.id,
    managed,
    trackExternal: !!journal,
    existing: !program,
    attached,
    retention,
    terminal(source) {
      const rule = env.finishOn;
      return (
        env.phase === 'open' && !!rule && same(rule.medium, source.medium) && rule.topic === source.topic
      );
    },
    onAttempt: (a, endpoint) => { if (author) operations.begin(a, endpoint); },
    onCommit(source, change, action) {
      emit('medium.committed', {
        subject: source.medium,
        actorId: action.subject,
        operationId: action.operationId,
        attemptId: action.attemptId,
        data: {
          topic: source.topic,
          op: action.op,
          changeId: change.changeId,
          grantVersion: action.grantVersion,
          version: change.cursor,
        },
      });
      const finish = env.finishOn;
      if (!first && finish && same(finish.medium, source.medium) && finish.topic === source.topic) {
        first = change;
        if (env.phase === 'open') return close('completed', change, change.changeId);
      }
      scheduler.notify(source);
      author?.changed(source.medium);
    },
  });
  const rights: Bindings = new Bindings({
    profile: a => resources.get(a).profile,
    medium(m) {
      const mounted = mounts.get(m.id);
      check(mounted && !mounted.closed && same(mounted.ref, m));
      return mounted.name;
    },
    supports: (m, t, op) => media.supports(m, t, op),
    changed: entry => {
      emit('binding.changed', {
        subject: entry.agent,
        data: {
          mediumId: entry.medium.id,
          version: entry.version,
          grants: entry.effective.map(g => ({ topic: g.topic, ops: g.ops })),
        },
      });
      scheduler.refresh();
    },
  });
  const resources: Resources = new Resources({
    run,
    options,
    limits,
    signal: abort.signal,
    emit,
    bindings: rights,
    allocation: media.allocation.bind(media),
    journal,
    stopped: a => scheduler.confirmedStopped(a),
    unknown: a => scheduler.unconfirmedStopped(a),
  });
  const scheduler: Scheduler = new Scheduler({
    inBudget,
    run,
    limits,
    reconcileMs,
    checkpoint: journal
      ? schedule => {
          journal.image.schedule = schedule;
          try {
            journal.persist();
          } catch {
            close('failed', { reason: 'checkpoint' });
          }
        }
      : undefined,
    withStopPermit: operation => options.stopping.run(operation),
    executor: a => resources.get(a).profile.executor,
    port: (a, x, c, s) => {
      const port = agentPort(env, a, x, c, s);
      author?.project(a, port);
      return port;
    },
    requiresReceipt: a => !!resources.get(a).profile.requireReceipt,
    receipt: (agent, turn, level, received) => {
      receipts.set(turn.id, { agent, turn, level, received });
    },
    transition: (kind, a, t, dispatch) => author?.transition(kind, a, t, dispatch),
    current: a => resources.current(a) && rights.canRun(a),
    version: (a, t) =>
      mounts.get(t.medium.id)?.closed ? undefined : rights.allowed(a, t, 'read', 'subscribe'),
    position: (t, p) => media.position(t, p),
    page: (t, p, end, n) => media.page(t, p, end, n),
    emit(kind, fields) {
      if (fields?.subject?.kind === 'activation') {
        const dispatch = (fields.data as { dispatch?: string })?.dispatch ?? 'unknown';
        activities.set(fields.subject.id, { state: kind.slice('activation.'.length), dispatch });
      }
      if (kind === 'activation.dispatched') quiescent = false;
      emit(kind, fields);
    },
    expired: () => close('expired', { reason: 'maxActivations' }),
    quiescent: () => {
      quiescent = true;
      emit('run.quiescent', { subject: run });
    },
  });

  const disconnecting = new Map<string, Promise<boolean>>();
  async function disconnect(ref: Medium) {
    const mount = mounts.get(ref.id);
    check(mount && same(ref, mount.ref));
    if (mount.disconnected) return true;
    if (disconnecting.has(ref.id)) return disconnecting.get(ref.id)!;
    mount.closed = true;
    rights.retireMedium(ref);
    void scheduler.stop(ref);
    const task = media
      .stop(ref)
      .then(
        () => {
          mount.disconnected = true;
          emit('medium.disconnected', { subject: ref });
          return true;
        },
        () => false,
      )
      .finally(() => disconnecting.delete(ref.id));
    disconnecting.set(ref.id, task);
    return task;
  }

  async function stopObject(t: Exclude<Target, RunRef>) {
    check(t.run === run.id);
    if (t.kind === 'medium') return !!(await bounded(disconnect(t), cleanupMs));
    if (t.kind === 'agent') {
      const member = resources.members.get(t.id);
      check(member && same(member.ref, t));
      resources.retire(member);
      void scheduler.stop(t);
      return !!(await bounded(resources.release(member), cleanupMs));
    }
    return !!(await bounded(scheduler.stop(t), cleanupMs));
  }

  function operatorStop(op: 'interrupt' | 'stopAgent', agent: Agent, req: Request, expected?: Activation) {
    return commands.run('operator', req, [op, agent, expected ?? null], async (operationId): Promise<StopReceipt> => {
      check(env.phase === 'open', 'CLOSING');
      check(!journal, 'UNSUPPORTED');
      // A new request can retry pending resource cleanup after the member has retired.
      const member = resources.members.get(agent?.id);
      check(member && same(member.ref, agent) && member.ready && member.profile.externalControl === true);
      let target: Agent | Activation = member.ref;
      if (op === 'interrupt') {
        check(expected?.kind === 'activation' && expected.run === run.id);
        const active = scheduler.currentActivation(member.ref);
        check(active && same(active, expected), 'CONFLICT');
        target = active;
      }
      emit('operator.' + op, {
        subject: member.ref, actorId: 'operator', operationId,
        data: target.kind === 'activation' ? { activationId: target.id } : {},
      });
      // Use the checked internal identity. No await between comparing and fencing this exact target.
      const stopped = await stopObject(target);
      return {
        operationId,
        status: stopped ? 'confirmed' : 'pending',
        execution: stopped || member.stopped ? 'stopped' : 'unknown',
        remaining: stopped ? [] : [target.id],
      };
    });
  }

  const env: Environment = {
    inBudget,
    run,
    media,
    recorder,
    scheduler,
    resources,
    rights,
    commands,
    journal,
    mounts,
    effects,
    operations,
    phase: 'preparing',
    signal: abort.signal,
    finish: value => close('completed', value),
    stopObject,
  };

  const policy: PolicyHost = {
    async setup(spec, setup) {
      check(!journal, 'UNSUPPORTED');
      check(!author && env.phase === 'preparing', 'CONFLICT');
      author = new PolicyRun(spec, {
        inBudget,
        managed,
        attached,
        limits,
        signal: abort.signal,
        current: a => resources.current(a) && rights.canRun(a),
        idle: a => scheduler.isIdle(a),
        executor: a => resources.get(a).profile.executor,
        fail: code => close('failed', { reason: code }),
      });
      await author.setup(setup);
    },
    async controller(control) {
      check(author && env.phase === 'open', 'CLOSING');
      await author.controller(control);
    },
  };
  function summarize(): Report {
    const members = [...resources.members.values()];
    const artifacts = members.filter(m => m.profile.artifacts && m.ready);
    const projects = resources.projects.inventory();
    const unresolved = [
      ...projects.filter(p => p.state === 'pending').map(p => p.id),
      ...members.filter(m => !m.released).map(m => m.ref.id),
      ...[...mounts.values()].filter(m => !m.disconnected).map(m => m.ref.id),
    ];
    return {
      runId: run.id,
      outcome: decision!.outcome,
      result: decision!.value,
      ...(operations.total && { operations: operations.snapshot(), operationCount: operations.total }),
      ...(author?.inputs.pending.size && { pendingDeliveries: [...author.inputs.pending] }),
      ...(author && receipts.size && { receipts: [...receipts.values()] }),
      ...(author?.problem && { problem: author.problem }),
      ...((author || projects.length) && {
        inventory: {
          ...(projects.length && { projects }),
          members: members.map(m => ({
            agent: m.ref,
            operationId: m.operationId,
            allocated: !!m.lease,
            stopped: m.stopped,
            released: m.released,
          })),
          media: [...mounts.values()].map(m => ({
            medium: m.ref,
            ownership: m.ownership,
            disconnected: m.disconnected,
          })),
        },
      }),
      execution: members.every(m => m.stopped) ? 'stopped' : 'unknown',
      resources: unresolved.length ? 'pending' : 'released',
      artifacts: !artifacts.length ? 'na' : artifacts.every(m => m.published) ? 'published' : 'incomplete',
      evidence: recorder.partial || effects.size ? 'partial' : 'complete',
      unresolved: [...unresolved, ...effects, ...(author?.inputs.unresolved ?? [])],
      usage: {
        activations: Math.max(scheduler.state().dispatched, journal?.image.schedule?.dispatched ?? 0),
        inputTokens: null,
        outputTokens: null,
        cost: null,
      },
    };
  }

  async function settle(initial: boolean) {
    const members = [...resources.members.values()];
    if (!initial && !journal && effects.size) {
      const checking = new AbortController();
      try {
        await bounded(operations.reconcile(effects, checking.signal, performance.now() + cleanupMs), cleanupMs);
      } finally {
        checking.abort();
      }
    }
    await bounded(
      Promise.allSettled([
        ...members.map(m => resources.release(m)),
        ...[...mounts.values()].map(m => disconnect(m.ref)),
      ]),
      cleanupMs,
    );
    resources.projects.settle();
    for (const m of members)
      if (!m.released) {
        if (!m.stopped) scheduler.unconfirmedStopped(m.ref);
        emit('resource.pending', { subject: m.ref, operationId: m.operationId });
      }
    for (const mount of mounts.values()) if (!mount.disconnected) emit('resource.pending', { subject: mount.ref });
    if ([...mounts.values()].every(m => m.disconnected)) {
      try {
        media.close();
      } catch {
        emit('evidence.gap', { subject: run });
      }
    }
    report = summarize();
    env.phase = 'closed';
    if (initial) {
      emit('usage.reported', { subject: run, data: report.usage });
      emit('run.closed', { subject: run, data: { outcome: report.outcome, changeId: decision!.changeId ?? null } });
      recorder.close();
    }
    if (directory) {
      try {
        const file = join(directory, 'record.json');
        writeFileSync(file + '.tmp', recorder.exportRecord(report), { mode: 0o600 });
        renameSync(file + '.tmp', file);
      } catch {
        report.evidence = 'partial';
        emit('evidence.gap', { subject: run });
      }
    }
    if (journal && !journal.closed) {
      journal.image.report = structuredClone(report);
      try {
        journal.persist();
      } finally {
        // A timed-out local executor is still alive. Hold the ownership lock
        // through a later live reconciliation, or until the process exits.
        if (report.execution === 'stopped' && report.resources === 'released') journal.close();
      }
    }
    return structuredClone(report);
  }

  function close(outcome: Report['outcome'], value: Json, changeId?: string) {
    if (decision) return;
    // A terminal commit already checked its deadline in the transaction.
    if (!changeId && outcome === 'completed' && !inBudget()) return;
    // The matched change is already durable when closing from an open-phase commit.
    if (!changeId || env.phase === 'preparing') {
      try {
        media.decide(outcome, changeId ? first : undefined);
      } catch {
        emit('evidence.gap', { subject: run });
        outcome = 'failed';
        value = null;
        changeId = undefined;
      }
    }
    decision = { outcome, value: structuredClone(value), changeId };
    opened.resolve(false);
    env.phase = 'closing';
    resources.projects.fence();
    if (journal) {
      journal.image.decision = { outcome, result: decision.value };
      try {
        journal.persist();
      } catch {
        emit('evidence.gap', { subject: run });
      }
    }
    clearTimeout(deadline);
    emit('run.closing', { subject: run, data: { outcome, changeId: changeId ?? null } });
    for (const operationId of effects) emit('effect.unknown', { operationId });
    scheduler.close();
    abort.abort();
    author?.close(outcome);
    void settle(true).then(done.resolve, done.reject);
  }

  async function launch() {
    let setupActive = true;
    try {
      if (!program) {
        check(journal?.image.schedule, 'CONFLICT');
        const { image } = journal;
        emit('evidence.gap', { subject: run });
        emit('run.recovered', { subject: run, data: { version: image.epoch } });
        resources.register(image.members);
        for (const { ref, name, spec } of image.mounts) {
          try {
            const capabilities = media.mount(ref, spec);
            mounts.set(ref.id, { name, ref, ownership: spec.ownership, closed: false, disconnected: false });
            emit('medium.mounted', { subject: ref, data: { ownership: spec.ownership, capabilities } });
          } catch (error) {
            if (media.isAttached(ref))
              mounts.set(ref.id, { name, ref, ownership: spec.ownership, closed: true, disconnected: false });
            throw error;
          }
        }
        env.finishOn = image.finishOn;
        await resources.reopen(image.members, () => check(!decision, 'CLOSING'));
        if (decision) return;
        rights.restore(image.bindings);
        scheduler.restore(journal.image.schedule);
      } else
        await program.setup(
          Object.assign(programPort(env, true, () => setupActive) as Setup, { [policyHost]: policy }),
          input,
        );
      setupActive = false;
      if (decision || !inBudget()) return;
      check(![...resources.members.values()].some(m => m.opening), 'CONFLICT');
      if (env.finishOn && !first) media.checkSubscription(env.finishOn);
      emit('setup.committed', { subject: run });
      if (first) return close('completed', first, first.changeId);
      if (journal) {
        journal.image.finishOn = env.finishOn;
        journal.image.bindings = rights.checkpoint();
        journal.image.schedule = scheduler.checkpoint();
        journal.persist();
        if (Date.now() >= journal.image.deadlineAt) return close('expired', { reason: 'deadlineMs' });
      }
      env.phase = 'open';
      emit('run.open', { subject: run });
      author?.open();
      scheduler.open();
      opened.resolve(true);
      if (program?.controller) {
        let active = true;
        try {
          await program.controller(
            Object.assign(programPort(env, false, () => active) as Controller, { [policyHost]: policy }),
            input,
          );
        } finally {
          active = false;
        }
      }
    } catch (error) {
      const code = commandCode(error, 'INVALID');
      emit('command.rejected', { data: { code } });
      close('failed', { reason: code });
    } finally {
      setupActive = false;
    }
  }

  emit('run.preparing', { subject: run });
  deadline = setTimeout(
    () => close('expired', { reason: 'deadlineMs' }),
    Math.max(1, Math.ceil(deadlineAt - performance.now())),
  );
  queueMicrotask(() => void launch());
  const handle: Handle = {
    run,
    async tick() {
      check((await opened.promise) && author, 'UNSUPPORTED');
      check(inBudget(), 'CLOSING');
      return author.tick();
    },
    async ready() {
      check(await opened.promise, 'CLOSING');
    },
    snapshot: recorder.snapshot.bind(recorder),
    watch: recorder.watch.bind(recorder),
    async lookup(key) {
      const op = !journal && 'operationId' in key ? operations.lookup(key.operationId) : undefined;
      return op ? structuredClone(op) : (commands.lookup('operator', key) ?? lookup(env, key));
    },
    async result() {
      await done.promise;
      return structuredClone(report!);
    },
    async exportRecord() {
      await done.promise;
      return recorder.exportRecord(report!);
    },
    input: (target, value, req) =>
      commands.run('operator', req, ['input', target, value], () => {
        check(env.phase === 'open' && inBudget(), 'CLOSING');
        check(!journal, 'UNSUPPORTED');
        check(!author?.fixed, 'CONFLICT');
        check(resources.get(target).profile.externalInput);
        return scheduler.activate(target, { kind: 'input', value });
      }),
    interrupt: (agent, activation, req) => operatorStop('interrupt', agent, req, activation),
    stopAgent: (agent, req) => operatorStop('stopAgent', agent, req),
    stop: req =>
      commands.run('operator', req, ['stop'], async (operationId): Promise<StopReceipt> => {
        close('cancelled', null);
        const r = await done.promise;
        return {
          operationId,
          execution: r.execution,
          status: r.unresolved.length ? 'pending' : 'confirmed',
          remaining: r.unresolved,
        };
      }),
    reconcile: req =>
      commands.run('operator', req, ['reconcile'], async () => {
        check(decision, 'CONFLICT');
        await done.promise;
        if (journal?.closed) return structuredClone(report!);
        return (reconciling ??= settle(false).finally(() => {
          reconciling = undefined;
        }));
      }),
  };
  return Object.freeze(handle);
}
