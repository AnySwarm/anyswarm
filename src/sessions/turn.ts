import { isAbsolute } from 'node:path';
import { projections } from '../contracts/policy.js';
import { failure } from '../contracts/commands.js';
import type { Activation, Agent, AgentPort, Cause } from '../contracts/sdk.js';
import type { Lease } from '../contracts/ports.js';
import type {
  NativeInput, NativeOutput, NativeReply, NativeSettings, NativeTool, SessionCommand, ExecutionEnvironment,
} from '../contracts/session.js';
import { project, selectTools, type SessionTool } from './tools.js';

/** Private deployment events can include raw inputs and tool results. Do not publish them as Run facts. */
export type SessionEvent = { agent: Agent; activation: Activation } & (
  | { type: 'input'; prompt: string; tools: readonly NativeTool[] }
  | NativeOutput
  | (NativeReply & { operationId?: string; effect?: string })
);

type Settings = NativeSettings<string> | (Omit<NativeSettings<'pi'>, 'baseUrl' | 'apiKey' | 'localAuth'> & {
  piProfile: { directory: string; provider: string };
});

export interface SessionOptions {
  environment: ExecutionEnvironment;
  workspaces?: Readonly<Record<string, import('../environments/workspace.js').Workspace>>;
  /** Defaults to the installed Node worker on this host. Supply its absolute path in a remote image. */
  command?: SessionCommand;
  settings: Settings | ((agent: Agent, activation: Activation) => Settings);
  /** Omit to use the tool routes declared by the author policy. An explicit empty list exposes none. */
  tools?: readonly SessionTool[];
  observe?: (event: SessionEvent) => void;
  /** Maximum time to wait for a positive stop observation, in milliseconds. */
  stopMs?: number;
}

export interface MemberSession {
  lease: Lease;
  children: Map<string, Agent>;
  thread?: { backend: string; sessionId: string };
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateSettings(input: Settings, external: boolean, trustedLocal?: boolean): NativeSettings<string> {
  let settings: NativeSettings<string>;
  if (!external && input?.backend === 'pi' && !input.piProfile &&
      (!('baseUrl' in input) || !nonempty(input.baseUrl) || input.baseUrl === 'https://pi.invalid'))
    throw Object.assign(Error('PI_PROFILE_MISSING'), { code: 'PI_PROFILE_MISSING' });
  if (input && input.piProfile !== undefined) {
    if (!trustedLocal || external) throw failure('UNSUPPORTED');
    if (input.backend !== 'pi' || !nonempty(input.piProfile?.directory) || !isAbsolute(input.piProfile.directory) ||
      !nonempty(input.piProfile.provider) || 'localAuth' in input || 'apiKey' in input || 'baseUrl' in input)
      throw failure('INVALID');
    // Preserve the native wire shape without serializing a credential or a usable endpoint.
    settings = { ...input, apiKey: 'local-sign-in', baseUrl: 'https://pi.invalid' };
  } else {
    if (!input || !('baseUrl' in input)) throw failure('INVALID');
    settings = input;
  }
  if (!settings || !nonempty(settings.backend) || (!external && !['codex', 'pi', 'dsh', 'freehand'].includes(settings.backend)) ||
    ![settings.model, settings.baseUrl, settings.effort, settings.apiKey].every(nonempty) ||
    !['tools-only', 'writable'].includes(settings.workspace)) throw failure('INVALID');
  const url = URL.parse(settings.baseUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw failure('INVALID');
  return settings;
}

type Event = Omit<Extract<SessionEvent, { type: 'input' }>, 'agent' | 'activation'> | NativeOutput | NativeReply;

export async function runSession(
  options: SessionOptions & { command: SessionCommand; external: boolean },
  session: MemberSession,
  cause: Cause,
  port: AgentPort,
  signal: AbortSignal,
  received?: (turn: Activation) => void,
): Promise<'settled' | 'failed' | 'unknown'> {
  const { self: agent, activation } = port;
  const settings = validateSettings(
    typeof options.settings === 'function' ? options.settings(agent, activation) : options.settings,
    options.external, options.environment.trustedLocal,
  );
  if (session.thread && session.thread.backend !== settings.backend) throw failure('CONFLICT');
  const tools = await project(port, selectTools(options.tools, projections.get(port)), session.children);
  const wake = cause.kind === 'change' ? cause.wake : undefined;
  const page = wake && (await port.changes(wake, { limit: 1 }));
  if (wake && !page?.items.length) throw failure('GAP');
  const data = cause.kind === 'change' ? page!.items[0].data : cause.value;
  const prompt = typeof data === 'string' ? data : JSON.stringify(data);
  const start: NativeInput<string> = {
    type: 'start',
    self: agent,
    activation,
    prompt,
    tools: tools.visible,
    settings,
  };
  const emit = (event: Event) => options.observe?.(structuredClone({ ...event, agent, activation }));
  emit({ type: 'input', prompt, tools: tools.visible });

  let opened = false;
  let answered = false;
  let invalid = false;
  let busy = false;
  let closed = false;
  async function onLine(line: string) {
    if (invalid || busy || closed) {
      invalid = true;
      throw failure('INVALID');
    }
    busy = true;
    try {
      return await receive(line);
    } catch (error) {
      invalid = true;
      throw error;
    } finally {
      busy = false;
    }
  }

  async function receive(line: string) {
    signal.throwIfAborted();
    if (answered) throw failure('INVALID');
    const frame: NativeOutput = JSON.parse(line);
    switch (frame.type) {
      case 'session': {
        const { backend, sessionId, resumed } = frame;
        if (
          opened ||
          backend !== settings.backend ||
          !nonempty(sessionId) ||
          resumed !== !!session.thread ||
          (session.thread && session.thread.sessionId !== sessionId)
        )
          throw failure('CONFLICT');
        session.thread = { backend, sessionId };
        opened = true;
        received?.(activation);
        break;
      }
      case 'call': {
        if (!opened || !nonempty(frame.id) || !nonempty(frame.name) || !('arguments' in frame))
          throw failure('INVALID');
        emit(frame);
        const reply = await tools.invoke(frame);
        signal.throwIfAborted();
        emit(reply);
        return JSON.stringify(reply);
      }
      case 'final':
        if (!opened || !nonempty(frame.text)) throw failure('INVALID');
        answered = true;
        break;
      case 'event':
        if (!nonempty(frame.name)) throw failure('INVALID');
        break;
      default:
        throw failure('INVALID');
    }
    emit(frame);
  }

  signal.throwIfAborted();
  // A failed transport does not prove a worker has stopped.
  let state;
  try {
    state = await options.environment.execute(session.lease, options.command, {
      signal,
      start: structuredClone(start),
      input: JSON.stringify(start),
      onLine,
    });
  } catch {
    return 'unknown';
  } finally {
    closed = true;
  }
  if (state !== 'settled') return state;
  if (invalid || busy || !answered || signal.aborted) return 'failed';
  if (wake && page)
    await port.ack(wake.subscription, page.proof, { requestId: 'session-ack-' + activation.id });
  return 'settled';
}
