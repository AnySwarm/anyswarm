import { ManagedRollback } from '../../contracts/commands.js';
import { admissions } from './inputs.js';
import type { Journal } from '../recovery/journal.js';
import { randomUUID } from 'node:crypto';
import type {
  Activation,
  Agent,
  AgentPort,
  Cause,
  CommandFailure,
  Controller,
  Controls,
  Json,
  Lookup,
  Medium,
  Request,
  RunRef,
  Setup,
  Target,
  Topic,
  Work,
} from '../../contracts/sdk.js';
import type { Media } from '../../media/index.js';
import type { Recorder } from '../../analysis/recorder.js';
import type { Bindings } from '../bindings/index.js';
import type { Scheduler } from '../activations/index.js';
import type { Resources } from './resources.js';
import { check, Commands, failure, identifier } from './commands.js';

export interface Environment {
  run: RunRef;
  journal?: Journal;
  media: Media;
  recorder: Recorder;
  scheduler: Scheduler;
  resources: Resources;
  rights: Bindings;
  commands: Commands;
  effects: Set<string>;
  operations: import('./operations.js').Operations;
  mounts: Map<
    string,
    { ref: Medium; name: string; ownership: 'owned' | 'attached'; closed: boolean; disconnected: boolean }
  >;
  signal: AbortSignal;
  phase: string;
  inBudget(): boolean;
  finishOn?: Topic;
  finish(value: Json): void;
  stopObject(target: Exclude<Target, RunRef>): Promise<boolean>;
}

type Access = { activation?: Activation; agent?: Agent; guard: () => void; signal: AbortSignal };

function command<S>(
  env: Environment,
  access: Access,
  req: Request,
  args: unknown[],
  perform: (id: string) => S | Promise<S>,
): Promise<S> {
  return (async () => {
    access.guard();
    if (env.journal && ['stop', 'delegate', 'wakeOnSelf'].includes(String(args[0]))) throw failure('UNSUPPORTED');
    const actor = access.agent?.id ?? 'host';
    const original =
      env.journal && args[0] === 'invoke' && typeof req?.requestId === 'string'
        ? env.media.lookup(req, actor, access.agent?.generation ?? 1)?.operationId
        : undefined;
    return env.commands.run(actor, req, args, perform, original);
  })().catch(error => {
    const code = (error as CommandFailure)?.code ?? 'INVALID';
    env.recorder.emit('command.rejected', { actorId: access.agent?.id, data: { code } });
    throw error;
  });
}

export function lookup(env: Environment, key: Lookup, agent?: Agent) {
  if (env.journal) {
    const receipt = env.media.lookup(key, agent?.id ?? ('requestId' in key ? 'host' : undefined), agent?.generation);
    if (receipt?.effect === 'committed' || receipt?.effect === 'not_committed') return receipt;
  }
  const status = env.commands.lookup(agent?.id ?? 'host', key);
  // An operator may also inspect a known operation identity. Payloads and
  // credentials are never returned by either receipt path.
  if (status && env.effects.has(status.operationId) && env.signal.aborted)
    return { ...status, state: 'unknown' as const, effect: 'unknown' as const };
  if (status && status.state !== 'unknown' && !status.effect) return status;
  const durable = env.media.lookup(key, agent?.id ?? ('requestId' in key ? 'host' : undefined), agent?.generation);
  if (durable) return durable;
  if (status) return status;
  throw failure('DENIED');
}

function work(env: Environment, access: Access): Work {
  const { agent, guard, signal } = access;
  const authorize = (source: Topic, op: string) => {
    guard();
    if (!agent) return 0;
    const version = env.rights.allowed(agent, source, op);
    check(version);
    return version;
  };
  return {
    async lookup(key) {
      guard();
      return lookup(env, key, agent);
    },
    async readTopic(source, opts, req) {
      source = structuredClone(source);
      authorize(source, 'read');
      return command(env, access, req, ['readTopic', source, opts], operationId => {
        const page = env.media.readTopic(source, opts);
        env.recorder.emit('medium.read', {
          subject: source.medium,
          actorId: agent?.id,
          operationId,
          data: { topic: source.topic, through: page.through, changeIds: page.items.map(c => c.id) },
        });
        return page;
      });
    },
    async invoke(m, op, data, req) {
      guard();
      m = structuredClone(m);
      data = structuredClone(data);
      const route = env.media.describe(m, op, data);
      const source = { medium: m, topic: route.topic };
      const grantVersion = authorize(source, op);
      return command(env, access, req, ['invoke', m, op, data], async operationId => {
        const remoteWrite = route.effect === 'write' && env.media.isAttached(m);
        const replay = remoteWrite && env.journal && env.media.lookup({ operationId })?.effect;
        if (remoteWrite && replay !== 'committed' && replay !== 'not_committed') env.effects.add(operationId);
        const attemptId = randomUUID();
        const fields = { subject: m, actorId: agent?.id, operationId, attemptId };
        try {
          const response = await env.media.invoke(
            {
              medium: m,
              subject: agent?.id ?? 'host',
              ...(access.activation && { activation: access.activation }),
              generation: agent?.generation ?? 1,
              grantVersion,
              operationId,
              attemptId,
              op,
              input: data,
              signal,
            },
            req.requestId,
            () => check(authorize(source, op) === grantVersion),
          );
          if ((!env.journal && !env.operations.canResolve(operationId)) || response.effect !== 'unverified')
            env.effects.delete(operationId);
          env.operations.end(
            operationId,
            'confirmed',
            response.effect === 'none' ? undefined : response.effect,
            env.effects.has(operationId),
          );
          if (route.effect === 'read') {
            const page = response.value as { items?: { id: string }[] } | null;
            const changeIds =
              op === 'read' && Array.isArray(page?.items) && env.media.isStream(m) ? page.items.map(c => c.id) : [];
            env.recorder.emit('medium.read', { ...fields, data: { topic: route.topic, changeIds } });
          } else if (response.effect === 'unverified') env.recorder.emit('effect.unverified', fields);
          return response;
        } catch (error) {
          const code = (error as CommandFailure)?.code;
          if (code === 'UNKNOWN' || (remoteWrite && signal.aborted)) {
            env.operations.end(operationId, 'unknown', 'unknown', env.effects.has(operationId));
            env.recorder.emit('effect.unknown', fields);
            throw failure('UNKNOWN', operationId);
          }
          env.effects.delete(operationId);
          env.operations.end(
            operationId,
            'rejected',
            error instanceof ManagedRollback ? 'not_committed' : undefined,
          );
          throw error;
        }
      });
    },
  };
}

export function programPort(env: Environment, setup: boolean, valid: () => boolean): Setup | Controller {
  const guard = () => check(valid() && env.phase === (setup ? 'preparing' : 'open') && env.inBudget(), 'CLOSING');
  const access = { guard, signal: env.signal };
  const run = <T>(req: Request, args: unknown[], fn: (id: string) => T | Promise<T>) =>
    command(env, access, req, args, fn);
  const controls: Controls = {
    ...work(env, access),
    run: env.run,
    async snapshot(t) {
      guard();
      return env.recorder.snapshot(t);
    },
    watch(t, opts) {
      guard();
      return env.recorder.watch(t, opts);
    },
    spawn: (spec, req) => run(req, ['spawn', spec], id => env.resources.spawn(spec, id, guard)),
    bind: (a, m, grants, req) =>
      run(req, ['bind', a, m, grants, req.ifVersion], () => env.rights.grant(a, m, grants, req.ifVersion)),
    activate: (a, value, req) =>
      run(req, ['activate', a, value], () =>
        env.scheduler.activate(a, { kind: setup ? 'start' : 'input', value }, undefined, admissions.get(req)),
      ),
    wakeOn: (a, spec, req) => run(req, ['wakeOn', a, spec], () => env.scheduler.wakeOn(a, spec)),
    stop: (t, req) =>
      run(req, ['stop', t], async operationId => {
        const done = await env.stopObject(t);
        return {
          operationId,
          status: done ? 'confirmed' : 'pending',
          execution: t.kind === 'agent' || t.kind === 'activation' ? (done ? 'stopped' : 'unknown') : 'na',
          remaining: done ? [] : [t.id],
        };
      }),
  };
  if (!setup)
    return {
      ...controls,
      signal: env.signal,
      finish: (value, req) => run(req, ['finish', value], () => env.finish(value)),
    } satisfies Controller;
  return {
    ...controls,
    mount: (name, spec, req) =>
      run(req, ['mount', name, spec], () => {
        identifier(name);
        check(![...env.mounts.values()].some(m => m.name === name), 'CONFLICT');
        const ref: Medium = Object.freeze({ kind: 'medium', id: randomUUID(), generation: 1, run: env.run.id });
        let capabilities;
        try {
          capabilities = env.media.mount(ref, spec);
        } catch (error) {
          if (env.media.isAttached(ref)) {
            env.mounts.set(ref.id, {
              ref,
              name,
              ownership: spec.ownership,
              closed: true,
              disconnected: false,
            });
            env.recorder.emit('medium.mounted', { subject: ref, data: { status: 'invalid' } });
          }
          throw error;
        }
        env.mounts.set(ref.id, { ref, name, ownership: spec.ownership, closed: false, disconnected: false });
        if (env.journal) {
          env.journal.image.mounts.push({ ref, name, spec: structuredClone(spec) });
          env.journal.persist();
        }
        env.recorder.emit('medium.mounted', { subject: ref, data: { ownership: spec.ownership, capabilities } });
        return ref;
      }),
    delegate: (rule, req) =>
      run(req, ['delegate', rule], () => env.rights.delegate(rule, env.resources.profile(rule.profile))),
    finishOn: (source, req) =>
      run(req, ['finishOn', source], () => {
        check(!env.finishOn, 'CONFLICT');
        env.media.checkSubscription(source);
        env.finishOn = structuredClone(source);
      }),
  } satisfies Setup;
}

export function agentPort(
  env: Environment,
  agent: Agent,
  activation: Activation,
  cause: Cause,
  signal: AbortSignal,
): AgentPort {
  const guard = () => check(env.phase === 'open' && env.inBudget() && env.scheduler.active(agent, activation) && !signal.aborted);
  const access = { activation, agent, guard, signal };
  const run = <T>(req: Request, args: unknown[], fn: (id: string) => T | Promise<T>) =>
    command(env, access, req, args, fn);
  const port: AgentPort = {
    ...work(env, access),
    self: agent,
    activation,
    cause,
    async bindings() {
      guard();
      // A granted operation named append can be a remote call or even a read.
      // Project only the actor's own granted operations, never endpoint credentials.
      return structuredClone(env.rights.list(agent).map(binding => ({
        ...binding,
        committedWrites: env.media.isAttached(binding.medium) ? [] : binding.grants.map(({ topic, ops }) => ({
          topic,
          ops: ops.filter(op => op !== 'read' && op !== 'subscribe' &&
            env.media.describe(binding.medium, op, { topic }).effect === 'write'),
        })).filter(g => g.ops.length),
      })));
    },
    async changes(w, opts) {
      guard();
      return env.scheduler.changes(agent, activation, w, opts.limit);
    },
    ack: (s, proof, req) => run(req, ['ack', s, proof], () => env.scheduler.ack(agent, activation, s, proof)),
    wakeOnSelf: (spec, req) => run(req, ['wakeOnSelf', spec], () => env.scheduler.wakeOn(agent, spec)),
    spawn: (name, req) =>
      run(req, ['spawn', name], id => {
        const rule = env.rights.rule(agent, name);
        return env.resources.spawn({ name: 'child-' + id, profile: rule.profile }, id, guard, { rule, signal });
      }),
    bind: (child, name, preset, req) =>
      run(req, ['bind', child, name, preset, req.ifVersion], () =>
        env.rights.bindChild(agent, name, child, preset, req.ifVersion),
      ),
    startChild: (child, name, req) =>
      run(req, ['startChild', child, name], () => {
        const eligible = env.rights.canStart(agent, name, child);
        const m = env.resources.get(child);
        check(!m.initialStart, 'CONFLICT');
        const x = env.scheduler.activate(m.ref, { kind: 'start', value: null }, eligible);
        m.initialStart = true;
        return x;
      }),
  };
  return Object.freeze(port);
}
