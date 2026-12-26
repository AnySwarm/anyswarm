import type { SafetyEnvelope } from './sdk.js';

export const limitKeys: Array<keyof SafetyEnvelope> = [
  'maxMembers',
  'maxActivations',
  'maxConcurrent',
  'maxQueue',
  'maxSubscriptions',
  'maxRedeliveries',
  'deadlineMs',
  'turnMs',
];

export const pageItems = 16;
export const pageBytes = 65536;

export function effectiveLimits(
  limits: SafetyEnvelope,
  options: { cleanupMs?: number; retention?: number; reconcileMs?: number },
) {
  const requested = {} as SafetyEnvelope;
  for (const key of limitKeys) requested[key] = limits[key];
  return {
    ...requested,
    cleanupMs: options.cleanupMs ?? 2000,
    retention: options.retention ?? 256,
    reconcileMs: options.reconcileMs ?? 100,
    pageItems,
    pageBytes,
  };
}
