import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { execute } from './client.js';
import type { Action } from './contracts.js';
import { runPattern, validate } from './validate.js';

const run = { type: 'string', pattern: runPattern.source, description: 'Run ID returned by start, create or list.' };
const member = { type: 'string', pattern: '^a[1-9][0-9]{0,8}$', description: 'Member ID from the run, e.g. a1.' };
const message = { type: 'string', minLength: 1, description: 'Instructions for the selected peers.' };
const count = { type: 'integer', minimum: 1, maximum: 32 };
const workspace = { type: 'string', enum: ['shared', 'worktree'],
  description: 'Use the live directory or a separate Git worktree per peer. Omit for sandbox.' };
const requestId = { type: 'string', minLength: 1, maxLength: 128,
  description: 'Unique operation key in this run. Reuse only to retry identical arguments.' };
const setup = {
  goal: { type: 'string', minLength: 1, description: 'Shared objective, constraints and checks.' },
  backend: { type: 'string', enum: ['codex', 'pi', 'orca', 'sandbox'], default: 'codex' },
  model: { type: 'string', minLength: 1, maxLength: 256 },
  maxAgents: { ...count, default: 6, description: 'Maximum concurrent members, including idle sessions.' },
  timeMs: { type: 'integer', minimum: 1, maximum: 2_147_483_647, description: 'Run deadline in milliseconds from creation.' },
  maxTokens: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER,
    description: 'Stop after reported aggregate token use reaches this threshold. Overshoot is possible. Codex and Pi only.' },
  workspace,
};

function tool(action: Action, description: string, properties: object, required: string[]) {
  return { name: 'swarm_' + action, description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

const tools = [
  tool('start', 'Launch a background FreeSwarm in this project. Peers can edit files and incur model usage.',
    { ...setup, count: { ...count, default: 2 } }, ['goal']),
  tool('create', 'Create an empty run in this project for a custom strategy. Add peers with swarm_spawn.', setup, ['goal']),
  tool('spawn', 'Add peers to a run. They receive the current goal and any additional message.',
    { run, count: { ...count, default: 1 }, workspace, message, requestId }, ['run']),
  tool('list', 'List runs in this project or check one run and its members.', { run }, []),
  tool('inspect', 'Inspect one member and its latest results.', { run, member }, ['run', 'member']),
  tool('send', 'Steer a member or omit member to update the shared goal and broadcast. Check progress separately.',
    { run, member, message, requestId }, ['run', 'message']),
  tool('interrupt', 'Interrupt a turn, keeping the session where supported.', { run, member, requestId }, ['run', 'member']),
  tool('stop', 'Retire one member. File edits remain.', { run, member, requestId }, ['run', 'member']),
  tool('close', 'End the run and stop all its members. File edits remain.', { run, requestId }, ['run']),
];

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const error = (code: number, message: string) => ({ error: { code, message } });
const failure = (text: string) => ({ result: { isError: true, content: [{ type: 'text', text }] } });

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function call(params: unknown) {
  if (!object(params) || typeof params.name !== 'string' || !tools.some(t => t.name === params.name))
    return error(-32602, 'Unknown AnySwarm tool');
  const input = params.arguments === undefined ? {} : params.arguments;
  if (!object(input) || Object.hasOwn(input, 'action')) return failure('Invalid arguments. Supply tool fields only.');
  const request = { ...input, action: params.name.slice('swarm_'.length) as Action };
  try {
    validate(request);
  } catch (reason) {
    return failure('Invalid arguments. ' + (reason as Error).message);
  }
  try {
    const result = await execute(request);
    return { result: { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] } };
  } catch (reason) {
    return failure(reason instanceof Error ? reason.message : 'AnySwarm operation failed');
  }
}

// Only this connection's handshake lives here. Run ownership stays with the local supervisor.
export async function serveMcp(): Promise<void> {
  if (process.env.ANYSWARM_MEMBER) throw new Error('A swarm member cannot serve controller tools');
  let state: 'new' | 'initializing' | 'ready' = 'new';
  async function handle(line: string) {
    let data: unknown;
    try { data = JSON.parse(line); }
    catch { return { id: null, ...error(-32700, 'Parse error') }; }
    if (!object(data) || data.jsonrpc !== '2.0' || typeof data.method !== 'string')
      return { id: null, ...error(-32600, 'Invalid request') };
    const { id, method, params } = data;
    if (id === undefined) {
      if (method === 'notifications/initialized' && state === 'initializing') state = 'ready';
      return;
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return { id: null, ...error(-32600, 'Invalid request ID') };
    if (method === 'ping') return { id, result: {} };
    if (method === 'initialize' && state === 'new') {
      if (!object(params) || typeof params.protocolVersion !== 'string')
        return { id, ...error(-32602, 'Missing protocol version') };
      state = 'initializing';
      return { id, result: {
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        serverInfo: { name: 'anyswarm', version: '0.1.0' }, capabilities: { tools: {} },
      } };
    }
    if (state !== 'ready') return { id, ...error(-32600, 'Initialize the MCP connection first') };
    if (method === 'tools/list') return { id, result: { tools } };
    if (method === 'tools/call') return { id, ...await call(params) };
    return { id, ...error(-32601, 'Method not found') };
  }

  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const reply = await handle(line);
    if (reply && !process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...reply }) + '\n'))
      await once(process.stdout, 'drain');
  }
}
