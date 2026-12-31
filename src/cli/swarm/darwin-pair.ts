import { execFileSync } from 'node:child_process';
import { localCodexTurn } from '../../native-sessions/local-codex.js';
import { localCodexProfile } from '../../sessions/local-codex.js';
import { sharedResponsesRoute } from '../../native-sessions/responses-route.js';
import { accessSync, constants, lstatSync, realpathSync, readFileSync, renameSync, existsSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { ControlStore } from './store.js';
import type { Command, Project } from './contracts.js';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DirectoryStore, providerFor } from '../../process/store.js';
import { darwinWorktree } from '../../environments/local.js';
import { type Workspace, verifyWorkspace, disjoint, directoryIdentity } from '../../environments/workspace.js';
import { sessionProfile, type SessionEvent } from '../../sessions/index.js';
import { explicitTurn } from '../../native-sessions/codex.js';
import { RpcProcess, StateStore, validate } from '../../native-sessions/common.js';
import type { NativeInput, ExecutionEnvironment } from '../../contracts/session.js';

import { fail, requireValue } from './contracts.js';

const supervisor = fileURLToPath(new URL('../../process/darwin-pair.py', import.meta.url));

export function checkDarwin(command: Command) {
  requireValue(process.platform === 'darwin' && process.getuid?.() && process.getuid() === process.geteuid?.() &&
    (command.backend === undefined || command.backend === 'codex') && command.authMode !== 'gateway' && command.deployment === undefined &&
    command.codexBinary === undefined && command.accountDirectory === undefined, 'UNSUPPORTED');
}

// Worst-case JSON escape per raw UTF-8 byte, plus tool envelope and filename.
const maxEncodedToolBytes = 6 * 65536 + 256;

function signedCodex(project: string) {
  const candidate = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
    .map(dir => join(dir, 'codex')).find(path => existsSync(path));
  requireValue(candidate, 'UNAVAILABLE');
  const binary = realpathSync(candidate);
  disjoint(project, binary);
  execFileSync('/usr/bin/codesign', ['--verify', '--strict',
    '-R=anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"', binary],
    { stdio: 'ignore', timeout: 5000 });
  return binary;
}

export function pairProfile(root: string, project: Workspace, command: Command, observe: (e: SessionEvent) => void) {
  checkDarwin(command);
  const binary = signedCodex(project.directory);
  const writable = command.permission === 'workspace-write';
  const tools = ['project_read','project_check', ...(writable ? ['project_write'] : [])].map(name => ({
    name, description: ({
      project_read: 'Read a UTF-8 file at the project root. No links or hidden files.',
      project_check: 'Test exact file contents against expected text. Never executes code.',
      project_write: 'Create or replace a project-root text file. No links or hidden files.',
    } as Record<string,string>)[name],
    inputSchema: { type: 'object', additionalProperties: false,
      properties: { path: { type: 'string' }, ...(name === 'project_read' ? {} : { text: { type: 'string' } }) },
      required: name === 'project_read' ? ['path'] : ['path','text'] },
  }));
  const options = { root: join(root, 'leases') };
  const base = darwinWorktree(options);
  const store = new DirectoryStore(options, true);
  const active = new Map<string, { abort: AbortController; done: Promise<void> }>();

  const environment: ExecutionEnvironment = {
    ...base, trustedLocal: true,
    async stop(lease) {
      const running = active.get(lease.resourceKey);
      if (running) {
        running.abort.abort();
        await running.done;
      }
      return base.stop(lease);
    },
    async execute(lease, _command, io) {
      requireValue(!active.has(lease.resourceKey) && io.start && !io.signal.aborted);
      const identity = verifyWorkspace(project).identity;
      const input = { ...io.start, tools } as NativeInput;
      validate(input);
      const state = new StateStore(input, join(store.workspace(lease), 'home'), project.directory);
      const session = store.open(input.self, lease);
      const writer = randomUUID();
      const abort = new AbortController();
      const signal = AbortSignal.any([io.signal, abort.signal]);
      const finished = Promise.withResolvers<void>();
      active.set(lease.resourceKey, { abort, done: finished.promise });
      let rpc: RpcProcess | undefined;
      const cancel = () => { rpc?.child.stdin.end(); };
      const emit = (frame: object) => io.onLine(JSON.stringify(frame));
      let lines = Promise.resolve();
      let success = false;
      try {
        store.reserve(lease, session, writer);
        let sequence = 0;
        const seen = new Set<string>();
        const invoke: import('../../native-sessions/common.js').Invoke = async (id, name, args) => {
          signal.throwIfAborted();
          verifyWorkspace(project);
          requireValue(tools.some(t => t.name === name) && !seen.has(id) && sequence < 128, 'DENIED');
          seen.add(id);
          const payload = JSON.stringify({ name, args });
          if (Buffer.byteLength(payload) > maxEncodedToolBytes)
            return { type: 'result', id, ok: false, code: 'DENIED' };
          const stem = join(state.directory, writer + '.' + (++sequence));
          writeFileSync(stem + '.tmp', payload, { mode: 0o600, flag: 'wx' });
          renameSync(stem + '.tmp', stem + '.request');
          const end = Date.now() + 3000;
          while (!existsSync(stem + '.result')) {
            signal.throwIfAborted();
            if (rpc?.child.exitCode != null || rpc?.child.signalCode != null) throw Error('UNAVAILABLE');
            if (Date.now() >= end) { abort.abort(); throw Error('UNAVAILABLE'); }
            await pause(15);
          }
          const result = JSON.parse(readFileSync(stem + '.result', 'utf8'));
          return result.ok ? { type: 'result', id, ok: true, value: result.value }
            : { type: 'result', id, ok: false, code: 'DENIED' };
        };
        const send = (frame: object) => {
          lines = lines.then(async () => { await emit(frame); });
          void lines.catch(() => abort.abort());
        };
        const connect = (args: string[], account: string, key?: string) => {
          signal.throwIfAborted();
          verifyWorkspace(project);
          requireValue(directoryIdentity(project.directory) === identity, 'CONFLICT');
          // A valid project_read can return up to six JSON bytes per input byte.
          args = [...args, '-c', 'tool_output_token_limit=' + maxEncodedToolBytes];
          writeFileSync(join(state.directory,writer+'.launch'), JSON.stringify({args,account,writable,identity}),
            {mode:0o600,flag:'wx'});
          rpc = new RpcProcess('/usr/bin/python3', ['-I', '-B', supervisor, store.path,
            lease.resourceKey, session, writer, binary], {
            HOME: state.directory, CODEX_HOME: state.directory, TMPDIR: state.directory,
            ...(key ? { ANYSWARM_SESSION_API_KEY: key } : {}), ANYSWARM_MEMBER: '1', PATH: '/usr/bin:/bin',
          }, project.directory);
          signal.addEventListener('abort', cancel, { once: true });
          return rpc;
        };
        let answer: string;
        if (input.settings.localAuth) {
          answer = await localCodexTurn(input,state,send,{connect,invoke});
        } else {
          const route = await sharedResponsesRoute(input.settings,state);
          try {
            answer = await explicitTurn(input,state,invoke,send,route,
              () => connect(['app-server'],state.directory,route.apiKey));
          } finally { route.close(); }
        }
        await lines;
        await emit({ type: 'final', text: answer });
        success = true;
      } catch (error) {
        cancel();
        if (error instanceof Error && error.message === 'MISSING_LOGIN') {
          observe({ type: 'event', name: 'native.failure', agent: input.self,
            activation: input.activation, data: { code: 'MISSING_LOGIN' } });
        }
      } finally {
        // The independent observer commits only after the transport exits.
        try {
          const until = Date.now() + 1800;
          while (!store.finished(lease, session) && Date.now() < until) await pause(20);
        } finally {
          signal.removeEventListener('abort', cancel);
          active.delete(lease.resourceKey);
          finished.resolve();
        }
      }
      if (!store.finished(lease, session)) return 'unknown';
      store.stop(input.self, lease, session);
      return success && !signal.aborted ? 'settled' : 'failed';
    },
  };
  const workspaces = { project };
  if (!command.responsesUrl) {
    return localCodexProfile({ environment, workspaces, binary, observe, model: command.model,
      provider: command.provider, effort: command.effort, permission: 'read-only' });
  }
  requireValue(command.model && process.env.ANYSWARM_RESPONSES_KEY, 'DENIED');
  return sessionProfile({ environment, workspaces, observe, tools: [],
    settings: { backend: 'codex', model: command.model, effort: command.effort ?? 'medium', workspace: 'tools-only',
      baseUrl: command.responsesUrl, apiKey: process.env.ANYSWARM_RESPONSES_KEY } });
}

// Serialize admission across independent clients sharing this control root.
export async function reservePair(store: ControlStore, project: Project, command: Command) {
  checkDarwin(command);
  signedCodex(project.directory);
  if (!command.responsesUrl) {
    const path = process.env.CODEX_HOME ?? join(homedir(), '.codex');
    requireValue(isAbsolute(path), 'DENIED');
    let account: string;
    try {
      account = realpathSync(path);
      const info = lstatSync(account);
      requireValue(info.isDirectory() && info.uid === process.getuid?.(), 'DENIED');
      accessSync(account, constants.R_OK | constants.X_OK);
    } catch (error) {
      fail((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'MISSING_LOGIN' : 'DENIED');
    }
    disjoint(project.directory, account);
  }
  const db = new DatabaseSync(join(store.root, 'pair.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=2000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS claims(project TEXT PRIMARY KEY, launch TEXT)');
    // Replay any historical receipt before touching the current claim or its leases.
    if (store.hasLaunch(project.identity, command.requestId!)) return store.reserve(project, command);
    const previous = db.prepare('SELECT launch FROM claims WHERE project=?').get(project.identity);
    if (!previous) requireValue(store.rows(project.identity).length === 0, 'CONFLICT');
    const row = previous && store.row(String(previous.launch));
    const view = row?.view && JSON.parse(row.view);
    // Only the claimed Owner can persist this terminal transition before run.start.
    const unstarted = view?.changes?.at(-1)?.kind === 'managed.preparation-failed-before-start';
    if (unstarted) {
      requireValue(row && row.project === project.identity && row.launch === previous?.launch &&
        row.state === 'closed' && row.run === null && view.launch === row.launch &&
        view.status === 'closed' && view.projectMode === 'managed' && !view.run &&
        view.members?.length === 0 && !view.report && JSON.parse(row.config).workspace === 'managed', 'CONFLICT');
    }
    if (row && (!unstarted || lstatSync(join(store.root, row.launch, 'leases'), { throwIfNoEntry: false }))) {
      const root = join(store.root, row.launch, 'leases');
      const path = join(root, 'leaf.sqlite');
      const directory = lstatSync(root, { throwIfNoEntry: false });
      requireValue(directory?.isDirectory() && directory.uid === process.getuid?.() &&
        !(directory.mode & 0o077) && realpathSync(root) === root, 'CONFLICT');
      const file = lstatSync(path, { throwIfNoEntry: false });
      requireValue(file?.isFile() && file.nlink === 1 && file.uid === process.getuid?.(), 'CONFLICT');
      const registry = new DatabaseSync(path, { readOnly: true });
      try {
        const rows = registry.prepare('SELECT * FROM leases').all();
        requireValue(rows.every(r => r.writer === null), 'CONFLICT');
        if (unstarted) {
          // Profile construction initializes the registry before the deadline check.
          // Even a retired allocation contradicts this terminal pre-start transition.
          requireValue(rows.length === 0 &&
            registry.prepare("SELECT 1 FROM deployment WHERE id=1 AND length(name)>0").get() &&
            !registry.prepare("SELECT 1 FROM sqlite_master WHERE name='pair_exit'").get(), 'CONFLICT');
        } else if (row.state === 'closed' && view?.report?.resources === 'released') {
          requireValue(rows.every(r => r.state === 'released' && r.session === null), 'CONFLICT');
        } else {
          // Only an independently observed owner death and sealed final tree
          // permit crash cleanup. Never publish a fictional completed Run.
          requireValue(registry.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pair_exit'").get(), 'CONFLICT');
          requireValue(rows.length > 0, 'CONFLICT');
          const pending = rows.filter(lease => lease.state !== 'released');
          requireValue(pending.length > 0, 'CONFLICT');
          const confirmed = pending.map(lease => {
            const proof = registry.prepare(
              'SELECT * FROM pair_exit WHERE resource=? ORDER BY rowid DESC LIMIT 1'
            ).get(lease.resource);
            requireValue(proof?.owner_dead === 1 && proof.owner === row.pid &&
              (proof.session === lease.session || lease.session === null), 'CONFLICT');
            return {lease, proof};
          });
          for (const { lease, proof } of confirmed) {
            const [run, id, generation] = JSON.parse(String(lease.owner));
            const agent = { kind: 'agent' as const, run, id, generation };
            const directory = new DirectoryStore({ root }, true);
            const provider = providerFor(directory);
            const [current] = directory.find(agent, String(lease.allocation));
            if (current) {
              if (lease.session !== null) directory.stop(agent, current, String(proof.session));
              requireValue(await provider.release(current, { requestId: 'recover-' + row.launch }) === 'released', 'CONFLICT');
            }
            requireValue(directory.find(agent, String(lease.allocation)).length === 0, 'CONFLICT');
          }
        }
      } finally { registry.close(); }
    }
    const receipt = store.reserve(project, command);
    requireValue(receipt.created, 'CONFLICT');
    db.prepare('INSERT OR REPLACE INTO claims VALUES (?,?)').run(project.identity, receipt.launch);
    db.exec('COMMIT');
    return receipt;
  } finally { db.close(); }
}
