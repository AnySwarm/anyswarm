/** Optional Codex Session command with an explicit post-emission event. The
 * public Session protocol remains the only route to authorized Medium tools. */
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { mkdir, writeFile, readFile, rename, access } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { NativeInput, NativeOutput, NativeReply } from '@anyswarm/core/sessions';
const lines = createInterface({ input: process.stdin }),
  waiting: Array<(line: string) => void> = [],
  queued: string[] = [];
lines.on('line', (line) => {
  const wait = waiting.shift();
  if (wait) wait(line);
  else queued.push(line);
});
const next = () =>
  new Promise<string>((resolve) => {
    const line = queued.shift();
    if (line !== undefined) resolve(line);
    else waiting.push(resolve);
  });
const emit = (frame: NativeOutput) => process.stdout.write(JSON.stringify(frame) + '\n');
let native: ReturnType<typeof spawn> | undefined;
try {
  const input = JSON.parse(await next()) as NativeInput<string>,
    binary = input.settings.binary,
    home = process.env.HOME;
  if (input.type !== 'start' || !binary || !isAbsolute(binary) || !home || !isAbsolute(home))
    throw Error('INVALID');
  const endpoint = new URL(input.settings.baseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) && process.env.AGENSH_ALLOW_REMOTE !== '1')
    throw Error('DENIED');
  const owner = createHash('sha256')
      .update(JSON.stringify([input.self.run, input.self.id, input.self.generation]))
      .digest('hex'),
    codexHome = join(home, 'codex-' + owner);
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  const statePath = join(codexHome, 'member-session.json');
  let previous: { owner: string; thread: string } | undefined;
  try {
    previous = JSON.parse(await readFile(statePath, 'utf8')) as { owner: string; thread: string };
    if (previous.owner !== owner || !previous.thread) throw Error('CONFLICT');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await writeFile(
    join(codexHome, 'config.toml'),
    [
      'project_doc_max_bytes=0',
      'agents.enabled=false',
      'web_search="disabled"',
      'analytics.enabled=false',
      'model_provider="agensh"',
      'model=' + JSON.stringify(input.settings.model),
      'model_reasoning_effort=' + JSON.stringify(input.settings.effort),
      '[model_providers.agensh]',
      'name="Agensh explicit scoped route"',
      'wire_api="responses"',
      'base_url=' + JSON.stringify(input.settings.baseUrl),
      'env_key="AGENSH_MODEL_KEY"',
      'request_max_retries=0',
      'stream_max_retries=0',
    ].join('\n') + '\n',
    { mode: 0o600 },
  );
  const clientEnvironment = JSON.parse(process.env.AGENSH_CLIENT_ENV ?? '{}') as Record<string, string>;
  if (
    Object.entries(clientEnvironment).some(
      ([key, value]) =>
        !/^[A-Z][A-Z0-9_]*$/.test(key) ||
        typeof value !== 'string' ||
        ['HOME', 'CODEX_HOME', 'PATH', 'AGENSH_MODEL_KEY'].includes(key),
    )
  )
    throw Error('INVALID');
  const nativeEnvironment = {
    ...clientEnvironment,
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    CODEX_HOME: codexHome,
    AGENSH_MODEL_KEY: input.settings.apiKey,
  };
  if (clientEnvironment.AGENSH_REPOSITORY_URL) {
    let initialized = true;
    try {
      await access(join(process.cwd(), '.git'));
    } catch {
      initialized = false;
    }
    const git = promisify(execFile);
    if (!initialized)
      await git('git', ['clone', clientEnvironment.AGENSH_REPOSITORY_URL, '.'], {
        env: nativeEnvironment,
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      });
    await git('git', ['config', 'user.name', clientEnvironment.AGENSH_USERNAME ?? 'Swarm member'], {
      env: nativeEnvironment,
    });
    await git('git', ['config', 'user.email', (clientEnvironment.AGENSH_USERNAME ?? 'member') + '@swarm.local'], {
      env: nativeEnvironment,
    });
    emit({ type: 'event', name: 'agensh.repository.ready', data: { initial: !initialized } });
  }
  native = spawn(binary, ['app-server'], {
    cwd: process.cwd(),
    env: nativeEnvironment,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const child = native;
  if (!child.stdin || !child.stdout || !child.stderr) throw Error('UNAVAILABLE');
  child.stderr.on('data', (data) => process.stderr.write(data));
  const rpc = createInterface({ input: child.stdout }),
    requests = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let seq = 0;
  const send = (frame: unknown) =>
    new Promise<void>((resolve, reject) =>
      child.stdin!.write(JSON.stringify(frame) + '\n', (error) => (error ? reject(error) : resolve())),
    );
  const call = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = String(++seq);
      requests.set(id, { resolve, reject });
      void send({ id, method, params }).catch(reject);
    });
  const finished = Promise.withResolvers<string>();
  void finished.promise.catch(() => {});
  let thread = '',
    turn = '',
    answer = '';
  let busy = Promise.resolve();
  rpc.on('line', (line) => {
    const frame = JSON.parse(line) as {
      id?: string | number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: unknown;
    };
    if (frame.id !== undefined && !frame.method) {
      const waiter = requests.get(String(frame.id));
      if (waiter) {
        requests.delete(String(frame.id));
        if (frame.error) waiter.reject(Error('Native request rejected'));
        else waiter.resolve(frame.result);
      }
      return;
    }
    if (frame.id !== undefined) {
      busy = busy
        .then(async () => {
          if (frame.method === 'item/tool/call') {
            const params = frame.params!;
            if (params.threadId !== thread) throw Error('DENIED');
            const name = String(params.tool);
            if (!input.tools.some((t) => t.name === name)) throw Error('DENIED');
            const id = randomUUID();
            emit({ type: 'call', id, name, arguments: params.arguments as never });
            const reply = JSON.parse(await next()) as NativeReply;
            if (reply.type !== 'result' || reply.id !== id) throw Error('INVALID');
            await send({
              id: frame.id,
              result: {
                success: reply.ok,
                contentItems: [
                  { type: 'inputText', text: JSON.stringify(reply.ok ? reply.value : { code: reply.code }) },
                ],
              },
            });
            emit({ type: 'event', name: 'agensh.reply.emitted', data: { call: id } });
            if (name === 'retire' && reply.ok) {
              const value = reply.value as { status?: string; content?: Array<{ type?: string; text?: string }> };
              const result = value.content?.[0]?.text
                ? (JSON.parse(value.content[0].text) as { status?: string })
                : value;
              if (result.status === 'admitted')
                finished.resolve('Retired after publishing the public checkpoint.');
            }
            return;
          }
          if (frame.method?.includes('requestApproval')) {
            await send({ id: frame.id, result: { decision: 'decline' } });
            return;
          }
          throw Error('DENIED');
        })
        .catch((error) => finished.reject(error));
      return;
    }
    const params = frame.params ?? {};
    if (frame.method === 'turn/started') turn = String((params.turn as { id: string }).id);
    if (params.threadId === thread && frame.method === 'item/completed') {
      const item = params.item as {
        type: string;
        text?: string;
        phase?: string;
        command?: string;
        aggregatedOutput?: string;
        exitCode?: number;
      };
      if (item.type === 'agentMessage' && item.phase !== 'commentary') answer = item.text ?? '';
      if (item.type === 'commandExecution')
        emit({
          type: 'event',
          name: 'agensh.native.command',
          data: {
            command: item.command ?? '',
            output: item.aggregatedOutput ?? '',
            exitCode: item.exitCode ?? -1,
          },
        });
    }
    if (params.threadId === thread && frame.method === 'turn/completed') {
      const end = params.turn as { id: string; status: string };
      if (end.status === 'completed' && answer.trim()) finished.resolve(answer);
      else finished.reject(Error('UNAVAILABLE'));
    }
  });
  child.once('close', () => {
    finished.reject(Error('Native process closed'));
    for (const waiter of requests.values()) waiter.reject(Error('Native process closed'));
  });
  await call('initialize', {
    clientInfo: { name: 'agensh-session', version: '1' },
    capabilities: { experimentalApi: true },
  });
  await send({ method: 'initialized', params: {} });
  const result = (await call(previous ? 'thread/resume' : 'thread/start', {
    ...(previous
      ? { threadId: previous.thread, excludeTurns: true }
      : {
          ephemeral: false,
          dynamicTools: input.tools.map((tool) => ({ type: 'function', ...tool, deferLoading: false })),
        }),
    cwd: process.cwd(),
    model: input.settings.model,
    modelProvider: 'agensh',
    developerInstructions: input.settings.instructions,
    approvalPolicy: 'never',
    sandbox: input.settings.workspace === 'writable' ? 'danger-full-access' : 'read-only',
    config: {
      'features.multi_agent': false,
      'features.multi_agent_v2': false,
      'features.shell_tool': input.settings.workspace === 'writable',
      'features.apply_patch_freeform': input.settings.workspace === 'writable',
      'features.plugins': false,
    },
  })) as { thread: { id: string } };
  thread = result.thread.id;
  if (previous && previous.thread !== thread) throw Error('CONFLICT');
  const temporary = statePath + '.' + randomUUID();
  await writeFile(temporary, JSON.stringify({ owner, thread }), { mode: 0o600 });
  await rename(temporary, statePath);
  emit({ type: 'session', backend: input.settings.backend, sessionId: thread, resumed: !!previous });
  await call('turn/start', {
    threadId: thread,
    effort: input.settings.effort,
    input: [{ type: 'text', text: input.prompt, text_elements: [] }],
  });
  const final = await finished.promise;
  await busy;
  emit({ type: 'final', text: final });
} catch (error) {
  emit({
    type: 'event',
    name: 'agensh.native.failure',
    data: { message: error instanceof Error ? error.message : 'UNAVAILABLE' },
  });
  process.exitCode = 1;
} finally {
  native?.kill('SIGTERM');
  lines.close();
  process.stdin.destroy();
}
