import type { Action, Request } from './contracts.js';

const setup = ['goal', 'backend', 'workspace', 'model', 'maxAgents', 'timeMs', 'maxTokens'];
const fields: Record<Action, string[]> = {
  start: [...setup, 'count'], create: setup, list: ['run'], inspect: ['run', 'member'],
  spawn: ['run', 'message', 'count', 'workspace', 'requestId'],
  send: ['run', 'member', 'message', 'requestId'],
  interrupt: ['run', 'member', 'requestId'], stop: ['run', 'member', 'requestId'],
  close: ['run', 'requestId'],
};

export const runPattern = /^[a-f0-9]{24}$/;
function checkText(value: unknown, name: string, limit = 16_384): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || Buffer.byteLength(value) > limit)
    throw new Error('Invalid or missing ' + name);
}

export function validate(input: Request): void {
  if (!input || typeof input.action !== 'string' || !Object.hasOwn(fields, input.action))
    throw new Error('Unknown action. See anyswarm swarm --help');
  const { action, run, member, backend, workspace } = input;
  for (const [key, value] of Object.entries(input)) {
    if (key !== 'action' && value !== undefined && !fields[action].includes(key))
      throw new Error('Unexpected ' + key + ' for ' + action);
  }
  if (action === 'start' || action === 'create') checkText(input.goal, 'goal');
  else if (run !== undefined || action !== 'list') {
    if (typeof run !== 'string' || !runPattern.test(run)) throw new Error('Invalid or missing run');
  }
  if (member !== undefined || ['stop', 'interrupt', 'inspect'].includes(action)) {
    if (typeof member !== 'string' || !/^a[1-9]\d{0,8}$/.test(member)) throw new Error('Invalid or missing member');
  }
  if (input.message !== undefined || action === 'send') checkText(input.message, 'message');
  if (input.requestId !== undefined) checkText(input.requestId, 'requestId', 128);
  if (input.model !== undefined) {
    checkText(input.model, 'model', 256);
    if (/^-|\s/.test(input.model)) throw new Error('Invalid model');
  }
  if (workspace !== undefined && workspace !== 'shared' && workspace !== 'worktree') throw new Error('Invalid workspace');
  if (backend !== undefined && !['codex', 'pi', 'orca', 'sandbox'].includes(backend)) throw new Error('Invalid backend');
  for (const [key, value, limit] of [
    ['maxAgents', input.maxAgents, 32], ['count', input.count, 32],
    ['timeMs', input.timeMs, 2_147_483_647], ['maxTokens', input.maxTokens, Number.MAX_SAFE_INTEGER],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > limit))
      throw new Error('Invalid ' + key + ' (expected integer 1–' + limit + ')');
  }
  if (action === 'start' && (input.count ?? 2) > (input.maxAgents ?? 6)) throw new Error('Exceeds maxAgents');
  if (backend === 'sandbox' && workspace !== undefined)
    throw new Error('Sandbox members use private snapshots. Omit workspace.');
  if ((backend === 'sandbox' || backend === 'orca') && (input.maxTokens || workspace === 'worktree'))
    throw new Error('This backend cannot enforce maxTokens or use a native worktree');
  if (Buffer.byteLength(JSON.stringify(input)) > 100_000) throw new Error('Request exceeds size limit');
}
