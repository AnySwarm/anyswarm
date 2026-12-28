import { failure } from '../contracts/commands.js';
import { policyHost, policyPrograms, type Policy, type PolicyHost } from '../contracts/policy.js';
import type { Controller, Program, Setup } from '../contracts/sdk.js';

function host(port: Setup | Controller) {
  const runtime = (port as typeof port & { [policyHost]?: PolicyHost })[policyHost];
  if (!runtime) throw failure('UNSUPPORTED');
  return runtime;
}

/** Use an author policy anywhere an existing Host accepts a Program.
 * Return a fresh policy per Run when it captures mutable domain state. */
export function definePolicy(policy: Policy): Program<null> {
  if (
    !policy ||
    typeof policy.name !== 'string' ||
    !/^[a-zA-Z0-9_.:-]{1,160}$/.test(policy.name) ||
    typeof policy.setup !== 'function' ||
    (policy.onEvent !== undefined && typeof policy.onEvent !== 'function') ||
    (policy.failures !== undefined && !['fail', 'handle'].includes(policy.failures)) ||
    (policy.until !== undefined && policy.until !== 'initial-turns') ||
    (policy.result !== undefined && (typeof policy.result !== 'function' || !policy.until)) ||
    (policy.now !== undefined && typeof policy.now !== 'function') ||
    (policy.tickMs !== undefined &&
      (!Number.isSafeInteger(policy.tickMs) || policy.tickMs < 1 || policy.tickMs > 2147483647)) ||
    ((policy.tickMs !== undefined || policy.changes !== undefined) && (!policy.onEvent || policy.until)) ||
    (policy.failures === 'handle' && !policy.onEvent)
  )
    throw failure('INVALID');
  const fields = ['name', 'setup', 'onEvent', 'until', 'failures', 'result', 'tickMs', 'changes', 'now'];
  if (Object.keys(policy).some((key) => !fields.includes(key))) throw failure('UNSUPPORTED');
  const spec = Object.freeze({ ...policy });
  const program: Program<null> = Object.freeze({
    name: spec.name,
    setup: (s: Setup) => host(s).setup(spec, s),
    ...(spec.onEvent || spec.until ? { controller: (c: Controller) => host(c).controller(c) } : {}),
  });
  policyPrograms.add(program);
  return program;
}
