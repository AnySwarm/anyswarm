import { localCodexTurn } from './local-codex.js';
import { sharedResponsesRoute } from './responses-route.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '../contracts/sdk.js';
import type { NativeInput } from '../contracts/session.js';
import { serialCalls, digest, object, RpcProcess, StateStore, text, type Emit, type Invoke } from './common.js';

export async function codexTurn(input: NativeInput, store: StateStore, invoke: Invoke, emit: Emit): Promise<string> {
  if (input.settings.localAuth) return localCodexTurn(input, store, emit);
  const route = process.env.ANYSWARM_SHARED_CWD === '1' ? await sharedResponsesRoute(input.settings, store) : undefined;
  try {
    return await explicitTurn(input, store, invoke, emit, route ?? input.settings);
  } finally { route?.close(); }
}

export async function explicitTurn(input: NativeInput, store: StateStore, invoke: Invoke, emit: Emit,
  route: { baseUrl: string; apiKey: string }, connect?: () => RpcProcess): Promise<string> {
  const settings = input.settings;
  writeFileSync(join(store.directory, 'config.toml'), [
    ...(connect ? ['cli_auth_credentials_store="file"', 'check_for_update_on_startup=false', 'feedback.enabled=false'] : []),
    'project_doc_max_bytes=0', 'agents.enabled=false', 'model_provider="anyswarm"',
    'model=' + JSON.stringify(settings.model), 'model_reasoning_effort=' + JSON.stringify(settings.effort),
    'web_search="disabled"', 'analytics.enabled=false',
    'tools.experimental_request_user_input.enabled=false', 'tools.update_plan.enabled=false',
    '[model_providers.anyswarm]', 'name="AnySwarm explicit route"',
    'base_url=' + JSON.stringify(route.baseUrl), 'wire_api="responses"',
    'env_key="ANYSWARM_SESSION_API_KEY"', 'request_max_retries=0', 'stream_max_retries=0',
  ].join('\n') + '\n', { mode: 0o600 });
  const rpc = connect ? connect() : new RpcProcess(settings.binary ?? '/opt/anyswarm-backends/node_modules/.bin/codex', ['app-server'], {
    HOME: store.directory, CODEX_HOME: store.directory, ANYSWARM_SESSION_API_KEY: route.apiKey,
  });
  let threadId: string | undefined;
  let turnId: string | undefined;
  let answer: string | undefined;
  const finished = Promise.withResolvers<string>();
  // Multiple native requests can arrive together. Host replies remain bound to one call.
  const serialize = serialCalls();
  rpc.onRequest = async frame => {
    if (frame.method === 'item/commandExecution/requestApproval' || frame.method === 'item/fileChange/requestApproval')
      return { decision: 'decline' };
    if (frame.method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
    if (frame.method !== 'item/tool/call') throw Error('DENIED');
    const params = object(frame.params);
    if (!threadId || params.threadId !== threadId || (turnId && params.turnId !== turnId)) throw Error('DENIED');
    turnId ??= text(params.turnId);
    const name = text(params.tool);
    const known = input.tools.some(tool => tool.name === name);
    if (!known) return { success: false, contentItems: [{ type: 'inputText', text: '{"code":"DENIED"}' }] };
    const id = digest([input.activation, params.callId]);
    const activeTurn = turnId;
    return serialize(async () => {
      emit({ type: 'event', name: 'native.tool', data: { nativeId: text(params.callId), turnId: activeTurn, name } });
      const reply = await invoke(id, name, params.arguments as Json);
      return { success: reply.ok, contentItems: [{ type: 'inputText',
        text: JSON.stringify(reply.ok ? reply.value : { code: reply.code }) }] };
    });
  };
  rpc.onNotice = frame => {
    try {
      const params = object(frame.params);
      if (params.threadId !== threadId) return;
      if (frame.method === 'turn/started') {
        const turn = object(params.turn);
        if (turnId && turnId !== turn.id) throw Error('CONFLICT');
        turnId = text(turn.id);
      }
      if (frame.method === 'item/completed' && params.turnId === turnId) {
        const item = object(params.item);
        if (item.type === 'agentMessage' && item.phase !== 'commentary' && typeof item.text === 'string') answer = item.text;
        if (item.type === 'commandExecution' || item.type === 'fileChange') emit({ type: 'event', name: 'native.effect', data: {
          turnId: turnId!, type: String(item.type), id: String(item.id ?? ''), status: String(item.status ?? ''),
          digest: digest(item),
          ...(settings.captureCommands && item.type === 'commandExecution' ? {
            command: String(item.command ?? '').replaceAll(settings.apiKey, '[redacted]').replaceAll(route.apiKey, '[redacted]').slice(0, 16384),
            exitCode: typeof item.exitCode === 'number' ? item.exitCode : null,
          } : {}),
        } });
      }
      if (frame.method === 'thread/closed') throw Error('UNAVAILABLE');
      if (frame.method === 'turn/completed') {
        const turn = object(params.turn);
        if (turn.id !== turnId || turn.status !== 'completed' || !answer?.trim()) throw Error('UNAVAILABLE');
        emit({ type: 'event', name: 'native.turn', data: { turnId: turnId!, status: 'completed' } });
        finished.resolve(answer);
      }
    } catch { finished.reject(Error('UNAVAILABLE')); }
  };
  // The close event also settles an interrupted/disconnected turn.
  rpc.child.once('close', () => finished.reject(Error('UNAVAILABLE')));
  // Initialization failure may occur before the turn starts, so consume this early rejection.
  void finished.promise.catch(() => {});
  try {
    await rpc.request('initialize', { clientInfo: { name: 'anyswarm-native-session', version: '1' }, capabilities: { experimentalApi: true } });
    rpc.send({ method: 'initialized', params: {} });
    const resumed = store.previous !== undefined;
    const session = object(await rpc.request(resumed ? 'thread/resume' : 'thread/start', {
      ...(resumed ? { threadId: store.previous!.id, excludeTurns: true } : {
        ephemeral: false, allowProviderModelFallback: false, dynamicTools: input.tools.map(tool => ({ type: 'function', ...tool, deferLoading: false })),
      }),
      cwd: connect ? store.directory : store.cwd, model: settings.model, modelProvider: 'anyswarm',
      developerInstructions: settings.instructions,
      sandbox: settings.workspace === 'writable' ? 'danger-full-access' : 'read-only', approvalPolicy: 'never',
      config: {
        'features.multi_agent': false, 'features.multi_agent_v2': false, 'features.plugins': false,
        'features.remote_plugin': false, 'features.goals': false, 'features.view_image': false,
        'features.sleep_tool': false, 'features.image_generation': false, 'features.tool_suggest': false,
        'features.send_message_to_user_async': false,
        'features.defer_async_user_messaging': false, 'features.default_mode_request_user_input': false,
        'features.shell_tool': settings.workspace === 'writable',
        'features.apply_patch_freeform': settings.workspace === 'writable',
      },
    }));
    const thread = object(session.thread);
    const sandbox = object(session.sandbox);
    threadId = text(thread.id);
    if (thread.ephemeral || (resumed && threadId !== store.previous!.id) ||
        (settings.workspace === 'tools-only' && (sandbox.type !== 'readOnly' || sandbox.networkAccess))) throw Error('CONFLICT');
    store.save(threadId);
    emit({ type: 'session', backend: 'codex', sessionId: threadId, resumed });
    const reply = object(await rpc.request('turn/start', { threadId,
      effort: settings.effort, input: [{ type: 'text', text: input.prompt, text_elements: [] }] }));
    const active = text(object(reply.turn).id);
    if (turnId && turnId !== active) throw Error('CONFLICT');
    turnId = active;
    return await finished.promise;
  } finally { await rpc.close(); }
}
