import { createHash } from 'node:crypto';
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function sameWork(left, right) {
  const differences = [];
  if (left.program !== right.program) differences.push('program');
  for (const key of ['protocol', 'verdict', 'terminal', 'leases', 'recordKinds'])
    if (digest(left[key]) !== digest(right[key])) differences.push(key);
  if (left.calls !== right.calls) differences.push('calls');
  if (left.modelRequests !== 0 || right.modelRequests !== 0) differences.push('model-requests');
  if (left.capture?.dropped || right.capture?.dropped) differences.push('collector-loss');
  return { status: differences.length ? 'DIVERGED' : 'MATCH', differences };
}
export function summarize(samples) {
  const ordered = [...samples].sort((a, b) => a - b);
  if (!ordered.length) return { n: 0, min: null, median: null, max: null };
  return { n: ordered.length, min: ordered[0], median: (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2, max: ordered.at(-1) };
}
