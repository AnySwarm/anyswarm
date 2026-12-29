import { randomUUID } from 'node:crypto';
import { definePolicy } from '../build/policy.js';
import type { Policy } from '../contracts/policy.js';
import type {
  Activation,
  Agent,
  Handle,
  Json,
  Plan,
  Report,
  Request,
  SafetyEnvelope,
  StopReceipt,
} from '../contracts/sdk.js';
import { limitKeys } from '../contracts/limits.js';
import { failure } from '../contracts/commands.js';
import { createHost } from './index.js';
import type { HostOptions } from './options.js';

export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h'}`;
export type SwarmOptions = HostOptions & {
  timeout: Duration;
  maxConcurrent?: number;
  until?: 'initial-turns';
  limits?: Partial<Omit<SafetyEnvelope, 'deadlineMs'>>;
  /** Upper bounds supplied by the trusted deployment. */
  ceiling?: Partial<SafetyEnvelope>;
};
export type SwarmPlan = Plan & { defaultsVersion: 1; limits: SafetyEnvelope };
export interface SwarmHandle extends Handle {
  input(target: Agent, value: Json, req?: Request): Promise<Activation>;
  interrupt(agent: Agent, activation: Activation, req?: Request): Promise<StopReceipt>;
  stopAgent(agent: Agent, req?: Request): Promise<StopReceipt>;
  stop(req?: Request): Promise<StopReceipt>;
  reconcile(req?: Request): Promise<Report>;
}

function timeout(value: Duration) {
  if (typeof value === 'number') return value;
  const part = /^([1-9]\d*)(ms|s|m|h)$/.exec(value);
  if (!part) throw failure('INVALID');
  return Number(part[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 } as Record<string, number>)[part[2]];
}

function resolvePolicyAndLimits(options: SwarmOptions, spec: Policy | Policy['setup']) {
  if (typeof spec !== 'function' && options.until !== undefined) throw failure('CONFLICT');
  const program = definePolicy(
    typeof spec === 'function' ? { name: 'swarm', setup: spec, until: options.until } : spec,
  );
  const deadlineMs = timeout(options.timeout);
  if (options.maxConcurrent !== undefined && options.limits?.maxConcurrent !== undefined)
    throw failure('CONFLICT');
  if (options.limits && Object.hasOwn(options.limits, 'deadlineMs')) throw failure('CONFLICT');
  const requested: Partial<SafetyEnvelope> = { ...options.limits, deadlineMs };
  if (options.maxConcurrent !== undefined) requested.maxConcurrent = options.maxConcurrent;
  const limits: SafetyEnvelope = {
    maxMembers: 64,
    maxConcurrent: 8,
    maxActivations: 1024,
    maxQueue: 128,
    maxSubscriptions: 64,
    maxRedeliveries: 0,
    turnMs: Math.min(deadlineMs, 1800000),
    deadlineMs,
  };
  for (const key of limitKeys) {
    const minimum = key === 'maxSubscriptions' || key === 'maxRedeliveries' ? 0 : 1;
    const cap = options.ceiling?.[key] ?? 2147483647;
    const n = requested[key] ?? Math.min(limits[key], cap);
    if (
      !Number.isSafeInteger(cap) ||
      cap < minimum ||
      cap > 2147483647 ||
      !Number.isSafeInteger(n) ||
      n < minimum ||
      n > 2147483647
    )
      throw failure('INVALID');
    if (n > cap) throw failure('DENIED');
    limits[key] = n;
  }
  if (requested.maxConcurrent === undefined)
    limits.maxConcurrent = Math.min(limits.maxConcurrent, limits.maxMembers);
  return { program, limits };
}

/** Resolve budgets and structural constraints without allocating a member or opening a service. */
export async function planSwarm(options: SwarmOptions, spec: Policy | Policy['setup']): Promise<SwarmPlan> {
  const { program, limits } = resolvePolicyAndLimits(options, spec);
  const host = createHost({ ...options, directory: undefined, durable: false });
  const plan = await host.plan(program, null, limits);
  if (options.durable)
    return { ...plan, ok: false, unsupported: ['durable policy'], defaultsVersion: 1, limits };
  return { ...plan, defaultsVersion: 1, limits };
}

/** Start the same Host used by advanced Programs. Resolve the Handle before setup completes. */
export async function startSwarm(
  options: SwarmOptions,
  spec: Policy | Policy['setup'],
): Promise<SwarmHandle> {
  const { program, limits } = resolvePolicyAndLimits(options, spec);
  if (options.durable) throw failure('UNSUPPORTED');
  const request = () => ({ requestId: randomUUID() });
  const handle = await createHost(options).start(program, null, limits, request());
  const run: SwarmHandle = {
    ...handle,
    input: (a, v, r = request()) => handle.input(a, v, r),
    interrupt: (a, t, r = request()) => handle.interrupt(a, t, r),
    stopAgent: (a, r = request()) => handle.stopAgent(a, r),
    stop: (r = request()) => handle.stop(r),
    reconcile: (r = request()) => handle.reconcile(r),
  };
  return Object.freeze(run);
}
