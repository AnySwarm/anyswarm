import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { matchProcessIdentity, processIdentity, type ProcessIdentity } from '../core/service-process.js';

const runId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const liveStates = ['starting', 'running', 'stopping'];
const terminalStates = ['completed', 'stopped', 'failed'];
const sameOwner = (stat: { uid: number }) => !process.getuid || stat.uid === process.getuid();
const stateRoot = () => resolve(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'anyswarm');
export const defaultRunRoot = () => join(stateRoot(), 'runs');
export const localInstanceDirectory = () => join(stateRoot(), 'instances');

export type LocalRun = {
  version: 1;
  id: string;
  harness: string;
  workspace: string;
  launchDirectory?: string;
  host: 'Foreground' | 'Background' | 'History';
  state: string;
  updatedAt: number;
  identity?: ProcessIdentity;
  reportPath?: string;
};

export function recordLocalRun(id: string, harness: string, workspace: string) {
  const directory = localInstanceDirectory();
  const identity = process.platform === 'linux' ? processIdentity(process.pid).catch(() => undefined) : Promise.resolve(undefined);
  const host = process.stdin.isTTY && process.stdout.isTTY ? 'Foreground' : 'Background';
  const launchDirectory = process.cwd();
  let lastState = '';
  let pending = Promise.resolve();
  return (state: string, reportPath?: string) => {
    if (state === lastState) return pending;
    lastState = state;
    const updatedAt = Date.now();
    pending = pending.then(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const info = await lstat(directory);
      if (!info.isDirectory() || !sameOwner(info) || (info.mode & 0o077) !== 0) return;
      const file = join(directory, id + '.json');
      const temporary = join(directory, '.' + randomUUID() + '.tmp');
      try {
        const record: LocalRun = { version: 1, id, harness, workspace, launchDirectory, host, state, updatedAt, identity: await identity, reportPath };
        await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally { await rm(temporary, { force: true }); }
    }).catch(() => {});
    return pending;
  };
}

async function readOwnerJson(path: string, limit: number): Promise<{ data: Record<string, unknown>; time: number } | undefined> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return;
  try {
    const info = await handle.stat();
    if (!info.isFile() || !sameOwner(info) || (info.mode & 0o077) !== 0 || info.size > limit) return;
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) return;
    const data = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return { data, time: info.mtimeMs };
  } catch { /* A malformed or unreadable entry does not hide its neighbors. */ }
  finally { await handle.close().catch(() => {}); }
}

export async function listLocalRuns(outputRoot?: string) {
  const directory = localInstanceDirectory();
  const info = await lstat(directory).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  });
  if (info && (!info.isDirectory() || !sameOwner(info) || (info.mode & 0o077) !== 0)) {
    throw new Error('The local instance directory must be owned by the current user and private.');
  }
  const records = new Map<string, LocalRun>();
  const files = info ? await readdir(directory) : [];
  for (let index = 0; index < files.length; index += 16) {
    await Promise.all(files.slice(index, index + 16).map(async name => {
      const id = name.slice(0, -5);
      if (!name.endsWith('.json') || !runId.test(id)) return;
      const record = (await readOwnerJson(join(directory, name), 16_384))?.data as LocalRun | undefined;
      if (!record || record.version !== 1 || record.id !== id || typeof record.harness !== 'string' ||
          typeof record.workspace !== 'string' || !isAbsolute(record.workspace) || !Number.isFinite(record.updatedAt) ||
          !['Foreground', 'Background'].includes(record.host) || ![...liveStates, ...terminalStates].includes(record.state)) return;
      if (record.reportPath && (typeof record.reportPath !== 'string' || !isAbsolute(record.reportPath) ||
          basename(record.reportPath) !== 'project-run.json' || basename(dirname(record.reportPath)) !== id)) delete record.reportPath;
      if (record.launchDirectory && (typeof record.launchDirectory !== 'string' || !isAbsolute(record.launchDirectory))) delete record.launchDirectory;
      if (liveStates.includes(record.state)) {
        const identity = record.identity;
        const valid = identity && Number.isSafeInteger(identity.pid) && identity.pid > 0 &&
          typeof identity.startTime === 'string' && typeof identity.bootId === 'string';
        const owner = valid && process.platform === 'linux' && await matchProcessIdentity(identity).catch(() => undefined);
        if (!owner) record.state = 'unconfirmed';
      }
      records.set(id, record);
    }));
  }
  for (const root of new Set([defaultRunRoot(), ...(outputRoot ? [outputRoot] : [])])) {
    const directories = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (let index = 0; index < directories.length; index += 16) {
      await Promise.all(directories.slice(index, index + 16).map(async entry => {
        const id = entry.name;
        if (!entry.isDirectory() || !runId.test(id) || (records.has(id) && records.get(id)?.state !== 'unconfirmed')) return;
        const reportPath = join(root, id, 'project-run.json');
        const report = await readOwnerJson(reportPath, 512 * 1024);
        const data = report?.data;
        const state = data?.outcome === 'cancelled' ? 'stopped' : data?.outcome;
        const harness = data?.harness as { id?: unknown } | undefined;
        if (!report || data?.runId !== id || typeof state !== 'string' || !terminalStates.includes(state) ||
            typeof harness?.id !== 'string' || typeof data.cwd !== 'string' || !isAbsolute(data.cwd)) return;
        records.set(id, { version: 1, id, harness: harness.id, workspace: data.cwd, host: 'History', state,
          updatedAt: report.time, reportPath });
      }));
    }
  }
  return [...records.values()].sort((a, b) => Number(liveStates.includes(b.state)) - Number(liveStates.includes(a.state)) ||
    b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
