import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { Harness } from '@anyswarm/core';
import { defaults, inspectBackendConfiguration, type PersonalStartupFailure } from './config.js';
import { observe, serve } from './daemon.js';
import { GitHub, githubToken, safePath } from './github.js';
import { openInbox } from './inbox.js';
import { loadSettings, lockPersonalState, privateDirectory, stateDirectory } from './location.js';

type ActionContext = { args: string; cwd: string; signal: AbortSignal };

async function probe(cwd: string, shutdown: AbortSignal) {
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(1000)]);
  return observe({ cwd, signal }).catch(() => undefined);
}

async function setup(args: string, cwd: string, directory: string, shutdown: AbortSignal) {
  const { values } = parseArgs({ args: args.split(/\s+/).filter(Boolean), options: {
    repo: { type: 'string' }, user: { type: 'string', multiple: true }, path: { type: 'string', multiple: true },
    publish: { type: 'boolean' }, 'poll-ms': { type: 'string' },
  } });
  let guessed: string | undefined;
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    guessed = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)?.[1];
  } catch { /* A local Git checkout is optional. */ }
  const repository = values.repo ?? guessed;
  if (!repository) return 'Configure GitHub with operator.ts setup --repo owner/repo [--path README.md] [--user login] [--publish].';
  const paths = values.path?.length ? [...new Set(values.path)] : ['README.md'];
  const publish = values.publish ?? false;
  if (paths.length > 8 || paths.some(path => !safePath(path) || path === 'personal-output.patch')) {
    throw new Error('Select 1–8 existing text files using repository-relative paths without dot directories.');
  }
  const pollMs = Number(values['poll-ms'] ?? defaults.pollMs);
  if (!Number.isSafeInteger(pollMs) || pollMs < 2000 || pollMs > 300_000) throw new Error('Polling interval must be 2000–300000 ms.');
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(60_000)]);
  const github = new GitHub(repository, githubToken());
  const { account, repo } = await github.inspect(signal);
  const users = [...new Set((values.user ?? [account]).map(user => user.toLowerCase()))];
  if (!users.length || users.length > 20 || users.some(user => !/^[a-z0-9][a-z0-9-]{0,38}$/.test(user))) {
    throw new Error('Set 1–20 valid GitHub user logins.');
  }
  if (publish && repo.permissions?.push === false) throw new Error('The authenticated GitHub account needs write access for --publish.');
  const head = await github.head(signal);
  await Promise.all(paths.map(path => github.file(path, head.sha, signal)));
  const release = lockPersonalState(directory);
  try {
    const existing = await observe({ cwd, signal });
    if (existing) { existing.close(); throw new Error('Stop Personal before replacing its settings.'); }
    const file = join(directory, 'settings.json');
    const before = existsSync(file) ? loadSettings(directory) : undefined;
    if (before && existsSync(join(directory, 'personal.sqlite')) &&
        (JSON.stringify([...before.paths].sort()) !== JSON.stringify([...paths].sort()) ||
          before.account.toLowerCase() !== account.toLowerCase() ||
          JSON.stringify([...before.users].sort()) !== JSON.stringify([...users].sort()))) {
      throw new Error('This state has work under a different account, requester list or file scope. Choose a new state directory for the changed scope.');
    }
    if (before && before.repository.toLowerCase() !== repository.toLowerCase()) {
      throw new Error('This state is associated with another GitHub repository. Choose a new state directory.');
    }
    const temporary = join(directory, 'settings.' + randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, JSON.stringify({
        repository: repo.full_name, account, paths, users, publish, pollMs, since: before?.since ?? new Date().toISOString(),
      }) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temporary, file);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
  } finally { release(); }
  const backend = inspectBackendConfiguration(join(directory, 'runs'));
  return { configured: true, source: 'GitHub', account, repository: repo.full_name, users, paths, publish, backend,
    connection: 'repository and comment read verified',
    github: { repositoryRead: 'verified', commentRead: 'verified', contentRead: 'verified', replyWrite: 'unverified',
      publicationWrite: repo.permissions?.push === false ? 'repository-push-denied' : 'unverified' },
    requiredPermissions: publish ? 'Issues and Pull requests: read/write; Contents: read/write'
      : 'Issues and Pull requests: read/write; Contents: read',
    verification: 'After the backend configuration is valid, start initializes the Runtime. A real work item verifies Worker, model and reply connectivity. An approved publication verifies PR write access.' };
}

function directoryFor(cwd: string) {
  const directory = stateDirectory(cwd);
  privateDirectory(directory);
  return directory;
}

function lastStartupFailure(directory: string) {
  const inbox = existsSync(join(directory, 'personal.sqlite')) ? openInbox(directory, true) : undefined;
  try { return inbox?.get<PersonalStartupFailure | null>('startupFailure') ?? undefined; }
  finally { inbox?.close(); }
}

async function start(cwd: string, directory: string, signal: AbortSignal) {
  const settings = loadSettings(directory);
  const previous = await probe(cwd, signal);
  if (previous) { previous.close(); return { state: 'already_running', repository: settings.repository }; }
  signal.throwIfAborted();
  const backend = inspectBackendConfiguration(join(directory, 'runs'));
  if (backend.configuration === 'invalid') throw new Error(backend.hint);
  githubToken();
  const launchId = randomUUID();
  const log = openSync(join(directory, 'daemon.log'), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  let failure = false;
  let exited = false;
  try {
    const cli = fileURLToPath(new URL('../../scripts/anyswarm.js', import.meta.resolve('@anyswarm/core')));
    const project = fileURLToPath(new URL('./operator.js', import.meta.url));
    const entry = existsSync(project) ? project : fileURLToPath(new URL('./operator.ts', import.meta.url));
    const child = spawn(process.execPath, [cli, 'run', entry, 'serve'], {
      cwd, detached: true, stdio: ['ignore', log, log],
      env: { ...process.env, ANYSWARM_PERSONAL_DAEMON: '1', ANYSWARM_SUPER_STATE_DIR: directory, ANYSWARM_PERSONAL_LAUNCH: launchId },
    });
    child.on('error', () => { failure = true; });
    child.on('exit', () => { exited = true; });
    child.unref();
  } finally { closeSync(log); }
  for (let attempt = 0; !failure && !exited && attempt < 80; attempt++) {
    signal.throwIfAborted();
    const client = await probe(cwd, signal);
    if (client) {
      try {
        const state = await client.session.getState();
        if (state.phase === 'running') return { state: 'running', repository: settings.repository, account: settings.account, runId: state.runId };
        if (state.phase === 'finished') break;
      } catch {
        // The daemon may finish and close its observer between attach and getState.
        signal.throwIfAborted();
      } finally { client.close(); }
    }
    await pause(250, undefined, { signal });
  }
  const diagnostic = lastStartupFailure(directory);
  if (diagnostic?.launchId === launchId) throw new Error(`${diagnostic.phase}: ${diagnostic.hint}`);
  if (failure) throw new Error('Personal could not launch its background process. Check the Node installation and operator.ts logs.');
  throw new Error('Personal did not become ready. Use operator.ts jobs and logs for diagnostics.');
}

async function jobs({ args, cwd, signal }: ActionContext) {
  const directory = directoryFor(cwd);
  const settings = loadSettings(directory);
  const client = await probe(cwd, signal);
  try {
    const state = await client?.session.getState();
    const inbox = existsSync(join(directory, 'personal.sqlite')) ? openInbox(directory, true) : undefined;
    try {
      const status = inbox?.status(64, args || undefined);
      if (args && !status?.jobs.length) throw new Error('No Personal work found for that work ID or Issue.');
      return { state: state?.phase ?? 'stopped', settings, runId: state?.runId,
        live: args ? undefined : state?.business, ...status, cleanup: inbox?.get('cleanup'),
        startupFailure: inbox?.get('startupFailure') ?? undefined, log: join(directory, 'daemon.log') };
    } finally { inbox?.close(); }
  } finally { client?.close(); }
}

async function send(command: string, { args, cwd, signal }: ActionContext) {
  const client = await probe(cwd, signal);
  if (!client) {
    signal.throwIfAborted();
    if (command === 'stop') return { state: 'stopped', verification: 'Use operator.ts jobs for the last cleanup receipt.' };
    throw new Error('Start Personal with operator.ts start first.');
  }
  try {
    const request = { requestId: randomUUID() };
    if (command === 'stop') {
      if (args) throw new Error('Use stop to stop Personal or stop-work <work> to stop one work item.');
      const completion = client.session.completion;
      const receipt = await client.session.stop({ ...request, reason: 'owner_stop' });
      const result = await completion;
      return { state: 'stopped', receipt, cleanup: result?.cleanup ?? { status: 'pending' } };
    }
    const receipt = await client.session.input(`/${command} ${args}`, request);
    return receipt;
  } finally { client.close(); }
}

export function personalActions(definition: Harness) {
  const commands = ['ask', 'answer', 'stop-work', 'approve', 'reject', 'stop'] as const;
  return {
    setup: ({ args, cwd, signal }: ActionContext) => setup(args, cwd, directoryFor(cwd), signal),
    start: ({ args, cwd, signal }: ActionContext) => {
      if (args) throw new Error('Use start without arguments.');
      return start(cwd, directoryFor(cwd), signal);
    },
    jobs,
    logs: ({ cwd }: ActionContext) => {
      const directory = directoryFor(cwd);
      return { log: join(directory, 'daemon.log'), startupFailure: lastStartupFailure(directory) };
    },
    ...Object.fromEntries(commands.map(command => [command, (context: ActionContext) => send(command, context)])),
    ...(process.env.ANYSWARM_PERSONAL_DAEMON === '1' && { serve: ({ cwd, signal }: ActionContext) =>
      serve(definition, directoryFor(cwd), cwd, signal) }),
  };
}
