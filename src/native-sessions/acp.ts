import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '../contracts/sdk.js';
import type { NativeInput } from '../contracts/session.js';
import { digest, object, RpcProcess, StateStore, text, type Emit, type Invoke, type ObjectValue } from './common.js';
import { sharedResponsesRoute } from './responses-route.js';
import { mcpBroker } from './broker.js';

function dshSettings(input: NativeInput, store: StateStore) {
  const home = join(store.directory, 'dsh');
  const profile = join(home, 'profiles', 'acp');
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'anyswarm-session-acp', private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'] } } }), { mode: 0o600 });
  const blocked = ['tool-subagent', 'tool-subagent-fork', 'tool-subagent-control', 'tool-workflow', 'tool-web',
    'tool-skill', 'upstream-skills', 'skill-filesystem', 'plugin-manager', 'agent-instructions', 'llm-retry',
    ...(input.settings.workspace === 'tools-only' ? ['tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search', 'tool-jobs', 'tool-todo', 'tool-goal', 'mcp-resources'] : [])];
  const patch: ObjectValue[] = blocked.map(id => ({ id, disabled: true }));
  patch.push({ id: 'acp', config: { provider: 'anyswarm', model: input.settings.model } });
  patch.push({ id: 'agent-default-model', config: { provider: 'anyswarm', model: input.settings.model } });
  patch.push({ id: 'system-prompt', config: { personaPrefix: input.settings.instructions ?? '' } });
  patch.push({ id: 'llm-pi-ai', config: { providers: { anyswarm: {
    displayName: 'AnySwarm explicit route', apiKeyEnv: 'ANYSWARM_SESSION_API_KEY',
    api: 'openai-responses', baseURL: input.settings.baseUrl,
    models: [{ id: input.settings.model, contextWindow: 200_000, maxTokens: 32_768,
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } }],
  } } } });
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify(patch), { mode: 0o600 });
  return { args: ['--profile', 'acp'], env: {
    DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DSH_PERMISSION_MODE: 'danger-full-access',
  } };
}

function freehandSettings(input: NativeInput, store: StateStore) {
  if (input.settings.workspace === 'tools-only') throw Error('UNSUPPORTED');
  const shared = process.env.ANYSWARM_SHARED_CWD === '1';
  const binary = input.settings.binary ?? '/opt/freehand/bin/freehand';
  writeFileSync(join(store.directory, 'config.json'), JSON.stringify({
    auth: 'api_key', max_turns: null, session_titles: 'off', request_max_retries: 0,
    stream_max_retries: 0, unbounded_connection_retries: false,
    reasoning_effort: input.settings.effort,
  }), { mode: 0o600 });
  writeFileSync(join(store.directory, 'AGENTS.md'), [input.settings.instructions ?? '',
    'The AnySwarm tools for this activation are available through the ACP MCP server named anyswarm.',
    'Use `freehand mcp tools anyswarm --json` to inspect their schemas.',
    'Call a tool with `freehand mcp call anyswarm TOOL_NAME \'{"key":"value"}\'` from your native bash tool.',
    'Tool results return immediately. Choose the next action yourself. Do not use native subagent or team facilities or launch additional model processes. Use declared AnySwarm tools for permitted membership actions.',
    ...(shared ? ['If freehand is absent from PATH, use "$ANYSWARM_FREEHAND" as the executable.'] : [
      'The configured FreeHand executable is ' + JSON.stringify(binary) + '.',
      'Use that absolute executable path if your login shell does not preserve PATH.',
    ]),
    'Declared tools for this activation follow.', JSON.stringify(input.tools),
  ].join('\n') + '\n', { mode: 0o600 });
  return { args: ['--provider', 'openai-responses', '--model', input.settings.model,
    '--api-base', input.settings.baseUrl, '--api-key-env', 'ANYSWARM_SESSION_API_KEY',
    '--effort', input.settings.effort, 'acp'], env: { FREEHAND_HOME: store.directory, ...(shared && { ANYSWARM_FREEHAND: binary }) } };
}

export async function acpTurn(input: NativeInput, store: StateStore, invoke: Invoke, emit: Emit): Promise<string> {
  if (process.env.ANYSWARM_SHARED_CWD !== '1') return runAcp(input, store, invoke, emit);
  const route = await sharedResponsesRoute(input.settings, store);
  try {
    const settings = { ...input.settings, baseUrl: route.baseUrl, apiKey: route.apiKey };
    return await runAcp({ ...input, settings }, store, invoke, emit);
  } finally { route.close(); }
}

async function runAcp(input: NativeInput, store: StateStore, invoke: Invoke, emit: Emit): Promise<string> {
  const dsh = input.settings.backend === 'dsh';
  const launch = dsh ? dshSettings(input, store) : freehandSettings(input, store);
  const broker = await mcpBroker(input, invoke, emit);
  const rpc = new RpcProcess(input.settings.binary ?? (dsh
    ? '/opt/anyswarm-backends/node_modules/.bin/dsh' : '/opt/freehand/bin/freehand'), launch.args, {
    ...launch.env, HOME: store.directory, ANYSWARM_SESSION_API_KEY: input.settings.apiKey,
  });
  let sessionId: string | undefined;
  let answer = '';
  rpc.onRequest = async frame => {
    if (frame.method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
    throw Error('DENIED');
  };
  rpc.onNotice = frame => {
    if (frame.method !== 'session/update') return;
    try {
      const params = object(frame.params);
      if (params.sessionId !== sessionId) return;
      const update = object(params.update);
      if (update.sessionUpdate === 'agent_message_chunk') {
        const content = object(update.content);
        if (content.type === 'text' && typeof content.text === 'string') answer += content.text;
      }
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        // ACP streams progress and the answer on the same channel. Text
        // preceding another tool belongs to an intermediate model response.
        if (update.sessionUpdate === 'tool_call') answer = '';
        emit({ type: 'event', name: 'native.effect', data: {
          nativeId: String(update.toolCallId ?? ''), type: String(update.sessionUpdate),
          status: String(update.status ?? ''), digest: digest(update),
        } });
      }
    } catch { /* Malformed notices cannot authorize an operation or settle a turn. */ }
  };
  try {
    const ready = object(await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: {},
      clientInfo: { name: 'anyswarm-native-session', version: '1' } }));
    if (ready.protocolVersion !== 1 || object(ready.agentInfo).name !== (dsh ? 'deepseek-harness-acp' : 'freehand'))
      throw Error('UNAVAILABLE');
    const resumed = !!store.previous;
    const session = object(await rpc.request(resumed ? (dsh ? 'session/resume' : 'session/load') : 'session/new', {
      ...(resumed ? { sessionId: store.previous!.id } : {}), cwd: store.cwd, mcpServers: [broker.declaration],
    }));
    sessionId = resumed ? store.previous!.id : text(session.sessionId);
    if (session.sessionId !== undefined && session.sessionId !== sessionId) throw Error('CONFLICT');
    if (dsh) {
      const options = Array.isArray(session.configOptions) ? session.configOptions as ObjectValue[] : [];
      const selected = options.find(option => option.id === 'model');
      if (selected && !String(selected.currentValue).includes(input.settings.model)) throw Error('CONFLICT');
      const configured = object(await rpc.request('session/set_config_option', {
        sessionId, configId: 'reasoning_effort', value: input.settings.effort,
      }));
      const config = (configured.configOptions as ObjectValue[]).find(option => option.id === 'reasoning_effort');
      if (config?.currentValue !== input.settings.effort) throw Error('CONFLICT');
    }
    store.save(sessionId);
    emit({ type: 'session', backend: input.settings.backend, sessionId, resumed });
    const result = object(await rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: input.prompt }] }));
    if (result.stopReason !== 'end_turn' || !answer.trim()) throw Error('UNAVAILABLE');
    emit({ type: 'event', name: 'native.turn', data: { status: 'completed' } });
    return answer;
  } finally {
    await rpc.close();
    await broker.close();
  }
}
