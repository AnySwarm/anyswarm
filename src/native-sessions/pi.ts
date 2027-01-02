import { mkdirSync, readFileSync } from 'node:fs';
import { providerProjection } from './projection.js';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Json } from '../contracts/sdk.js';
import type { NativeInput } from '../contracts/session.js';
import { serialCalls, digest, object, StateStore, text, type Emit, type Invoke } from './common.js';

type PiSession = {
  sessionId: string;
  sessionFile: string;
  model?: { id: string; provider: string; baseUrl?: string };
  thinkingLevel: string;
  prompt(prompt: string): Promise<void>;
  getLastAssistantText(): string | undefined;
  subscribe(listener: (event: Record<string, unknown>) => void): () => void;
  dispose(): void;
};
type PayloadHook = (value: unknown, ...args: unknown[]) => unknown;
type Stream = (model: unknown, context: unknown, options?: { onPayload?: PayloadHook }) => unknown;
type PiRuntime = {
  stream: Stream;
  streamSimple: Stream;
  getError(): string | undefined;
  checkAuth(provider: string): Promise<{ type: string } | undefined>;
  registerProvider(name: string, options: object): void;
  getModel(provider: string, id: string): { id: string; provider: string; baseUrl: string } | undefined;
};
type PiManager = { appendMessage(message: Record<string, unknown>): string };
type PiModule = {
  createAgentSession(options: object): Promise<{ session: PiSession; modelFallbackMessage?: string }>;
  createExtensionRuntime(): unknown;
  ModelRuntime: { create(options: object): Promise<PiRuntime> };
  SettingsManager: { inMemory(options: object): unknown };
  SessionManager: { create(cwd: string, directory: string): PiManager; open(file: string): PiManager };
};

// Pi merges its built-in catalog with models.json. A successful lookup alone
// says nothing about whether this account explicitly declared the route.
function declaredEndpoint(path: string, provider: string, id: string): string {
  try {
    const providers = object(JSON.parse(readFileSync(path, 'utf8')).providers);
    if (!Object.hasOwn(providers, provider)) throw Error();
    const route = object(providers[provider]);
    if (!Array.isArray(route.models)) throw Error();
    const matches = route.models.filter(model => model?.id === id);
    if (matches.length !== 1) throw Error();
    const endpoint = text(matches[0].baseUrl ?? route.baseUrl);
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw Error();
    return endpoint;
  } catch {
    // Never include parser diagnostics, which may contain credential values.
    throw Error('PI_PROFILE_MISSING');
  }
}

// Pi persists messages before a session observer can redact them. Keep the
// original failure in memory for Pi's control flow, and store only safe fields.
function protectHistory(manager: PiManager) {
  const append = manager.appendMessage.bind(manager);
  manager.appendMessage = message => {
    const { role, stopReason, api, provider, model, usage, timestamp } = message;
    if (role !== 'assistant' || (stopReason !== 'error' && stopReason !== 'aborted' && !message.errorMessage))
      return append(message);
    return append({ role, stopReason, api, provider, model, usage, timestamp, content: [], errorMessage: 'UNAVAILABLE' });
  };
}

// Pi constructs its own cwd and documentation sections after the session
// envelope is accepted. Protect the serialized provider request too, including
// replayed tool results and summaries. Keep local session files and real cwd intact.
function protectWorkspace(runtime: PiRuntime, store: StateStore, entry: string) {
  const project = providerProjection(store, [[dirname(dirname(entry)), '[pi]']]);
  for (const method of ['stream', 'streamSimple'] as const) {
    if (typeof runtime[method] !== 'function') throw Error('UNAVAILABLE');
    const send = runtime[method].bind(runtime);
    runtime[method] = (model, context, options) => send(model, context, {
      ...options,
      async onPayload(payload, ...args) {
        const request = await options?.onPayload?.(payload, ...args) ?? payload;
        return project(request);
      },
    });
  }
}

export async function piTurn(input: NativeInput, store: StateStore, invoke: Invoke, emit: Emit): Promise<string> {
  const entry = input.settings.module ?? '/opt/anyswarm-backends/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
  const sdk = await import(pathToFileURL(entry).href) as PiModule;
  const settings = input.settings;
  const profile = settings.piProfile;
  const provider = profile?.provider ?? 'anyswarm';
  const modelsPath = profile ? join(profile.directory, 'models.json') : null;
  // Keep the verified string independent of the mutable SDK model across session creation.
  const endpoint = modelsPath ? declaredEndpoint(modelsPath, provider, settings.model) : settings.baseUrl;
  const runtime = await sdk.ModelRuntime.create({
    authPath: join(profile?.directory ?? store.directory, 'auth.json'), modelsPath,
    modelsStorePath: join(store.directory, 'models-store.json'), allowModelNetwork: false, refreshOnCreate: false,
  });
  if (process.env.ANYSWARM_SHARED_CWD === '1') protectWorkspace(runtime, store, entry);
  if (!profile) runtime.registerProvider('anyswarm', {
    name: 'AnySwarm explicit route', api: 'openai-responses', baseUrl: settings.baseUrl,
    apiKey: settings.apiKey, authHeader: true,
    models: [{ id: settings.model, name: settings.model, api: 'openai-responses',
      reasoning: true, input: ['text'], contextWindow: 200_000, maxTokens: 32_768,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  const model = runtime.getModel(provider, settings.model);
  if (!model) throw Error(profile ? 'PI_PROFILE_MISSING' : 'UNAVAILABLE');
  if (profile && (runtime.getError() || model.provider !== provider || model.id !== settings.model ||
      model.baseUrl !== endpoint)) throw Error('PI_PROFILE_MISSING');
  if (profile && !(await runtime.checkAuth(provider))) throw Error('MISSING_LOGIN');
  const sessions = join(store.directory, 'sessions');
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  if (store.previous?.file) {
    const local = relative(sessions, store.previous.file);
    if (!local || local.startsWith('..') || local.startsWith('/')) throw Error('CONFLICT');
  }
  const manager = store.previous
    ? sdk.SessionManager.open(text(store.previous.file)) : sdk.SessionManager.create(store.cwd, sessions);
  protectHistory(manager);
  const resourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => settings.instructions,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {},
  };
  const serialize = serialCalls();
  const customTools = input.tools.map(tool => ({
    name: tool.name, label: tool.name, description: tool.description, parameters: tool.inputSchema,
    async execute(nativeId: string, args: Json) {
      return serialize(async () => {
        emit({ type: 'event', name: 'native.tool', data: { nativeId, name: tool.name } });
        const reply = await invoke(digest([input.activation, nativeId]), tool.name, args);
        return { content: [{ type: 'text', text: JSON.stringify(reply.ok ? reply.value : { code: reply.code }) }],
          details: { ok: reply.ok } };
      });
    },
  }));
  const { session, modelFallbackMessage } = await sdk.createAgentSession({
    cwd: store.cwd, agentDir: store.directory, model, thinkingLevel: settings.effort,
    modelRuntime: runtime, sessionManager: manager, resourceLoader,
    settingsManager: sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: true } }),
    tools: [...(settings.workspace === 'writable' ? ['read', 'bash', 'edit', 'write'] : []), ...input.tools.map(tool => tool.name)], customTools,
  });
  try {
    if (modelFallbackMessage || session.model?.id !== settings.model || session.model.provider !== provider ||
        session.model.baseUrl !== endpoint || session.thinkingLevel !== settings.effort ||
        (store.previous && session.sessionId !== store.previous.id)) throw Error('CONFLICT');
    store.save(text(session.sessionId), text(session.sessionFile));
    emit({ type: 'session', backend: 'pi', sessionId: session.sessionId, resumed: !!store.previous });
    let lastAssistantStopReason: string | undefined;
    const unsubscribe = session.subscribe(event => {
      if (event.type === 'tool_execution_end') emit({ type: 'event', name: 'native.effect', data: {
        nativeId: String(event.toolCallId ?? ''), name: String(event.toolName ?? ''),
        error: Boolean(event.isError), digest: digest(event.result),
      } });
      if (event.type === 'message_end') {
        const message = object(event.message);
        if (message.role === 'assistant') {
          lastAssistantStopReason = String(message.stopReason);
          if (['error', 'aborted', 'length'].includes(lastAssistantStopReason))
            emit({ type: 'event', name: 'native.turn', data: { status: lastAssistantStopReason } });
        }
      }
    });
    try { await session.prompt(input.prompt); } finally { unsubscribe(); }
    if (lastAssistantStopReason !== 'stop') throw Error('UNAVAILABLE');
    const answer = session.getLastAssistantText();
    if (!answer?.trim()) throw Error('UNAVAILABLE');
    emit({ type: 'event', name: 'native.turn', data: { status: 'completed' } });
    return answer;
  } finally { session.dispose(); }
}
