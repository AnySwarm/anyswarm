#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const freehand = '/opt/anyswarm/freehand/bin/freehand';
if (process.argv[2] === '--version') {
  const version = spawnSync(freehand, ['--version'], { encoding: 'utf8' });
  if (version.status !== 0 || !/^freehand \d+\.\d+\.\d+\s*$/.test(version.stdout)) process.exit(1);
  console.log(version.stdout.trim().slice('freehand '.length));
  process.exit(0);
}

const { ANYSWARM_EXECUTOR_SESSION_DIR: sessionDir, ANYSWARM_EXECUTOR_SYSTEM_PROMPT: profilePrompt,
  ANYSWARM_MODEL_BASE_URL: endpoint, ANYSWARM_MODEL_ID: model, ANYSWARM_MODEL_PROTOCOL: protocol } = process.env;
if (protocol !== 'responses' || !endpoint || !model || !sessionDir || !profilePrompt || !process.env.ANYSWARM_MODEL_API_KEY) {
  throw new Error('FreeHand requires an AnySwarm Responses route and its Worker session environment');
}

await mkdir(sessionDir, { recursive: true, mode: 0o700 });
await writeFile(join(sessionDir, 'AGENTS.md'), await readFile(profilePrompt), { mode: 0o600 });
await writeFile(join(sessionDir, 'config.json'), JSON.stringify({
  auth: 'api_key', max_turns: null, session_titles: 'off',
}), { mode: 0o600 });
const child = spawn(freehand, ['--provider', 'openai-responses', '--model', model, '--api-base', endpoint,
  '--api-key-env', 'ANYSWARM_MODEL_API_KEY', '--effort', 'medium', 'acp'], {
  stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, FREEHAND_HOME: sessionDir },
});

const publish = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const pending = new Map();
let sequence = 0;
let active;
function request(method, params) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
}

function exit() {
  child.kill('SIGTERM');
  process.exitCode = 1;
  process.stdin.destroy();
}
child.on('error', exit);
child.stdin.on('error', exit);
child.once('close', exit);
createInterface({ input: child.stdout }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { exit(); return; }
  if (message.method === 'session/update') {
    const update = message.params?.update;
    if (!active || !update) return;
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      active.text += update.content.text;
      publish({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: update.content.text } });
    } else if (update.sessionUpdate === 'tool_call') {
      publish({ type: 'tool_execution_start', toolCallId: update.toolCallId, toolName: update.title, args: update.rawInput });
    } else if (update.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(update.status)) {
      publish({ type: 'tool_execution_end', toolCallId: update.toolCallId, isError: update.status === 'failed' });
    }
    return;
  }
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  if (message.error) entry.reject(new Error('FreeHand ACP request failed'));
  else entry.resolve(message.result);
});
const ready = (async () => {
  const info = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  if (info?.protocolVersion !== 1 || info.agentInfo?.name !== 'freehand') throw new Error('FreeHand ACP v1 required');
  const session = await request('session/new', { cwd: process.cwd(), mcpServers: [] });
  if (typeof session.sessionId !== 'string' || !session.sessionId) throw new Error('FreeHand ACP did not provide a session');
  return session.sessionId;
})();
void ready.catch(exit);

function respond(message, data, code) {
  publish({ type: 'response', id: message.id, command: message.type, success: code === undefined,
    ...(code === undefined ? { data } : { code }) });
}

async function dispatch(message) {
  const sessionId = await ready;
  switch (message.type) {
    case 'get_state':
      respond(message, { isStreaming: !!active, sessionId });
      return;
    case 'clear_queue':
      respond(message, { steering: [], followUp: [] });
      return;
    case 'abort':
      if (active) {
        send({ method: 'session/cancel', params: { sessionId } });
        await active.done;
      }
      respond(message, {});
      return;
    case 'prompt':
      if (active || message.onlyWhileActive || typeof message.message !== 'string') break;
      publish({ type: 'agent_start' });
      publish({ type: 'message_start', message: { role: 'assistant' } });
      const turn = { text: '' };
      active = turn;
      turn.done = request('session/prompt', { sessionId, prompt: [{ type: 'text', text: message.message }] })
        .then(({ stopReason }) => stopReason === 'cancelled' ? 'aborted' : stopReason === 'end_turn' ? 'stop' : 'error', () => 'error')
        .then(stopReason => {
          publish({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: turn.text }], stopReason } });
          active = undefined;
          publish({ type: 'agent_settled', aborted: stopReason === 'aborted' });
        });
      respond(message, { disposition: 'started' });
      return;
    default:
      break;
  }
  respond(message, undefined, 'NOT_ALLOWED');
}

const input = createInterface({ input: process.stdin });
input.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { exit(); return; }
  void dispatch(message).catch(() => respond(message, undefined, 'PROCESS_EXITED'));
});
input.on('close', () => child.stdin.end());
