import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { darwinBootSession } from './host-identity.js';
import type { JsonValue } from './service-types.js';
import type { ServiceLifecycle, ServiceLifecycleContext, ServiceStorage, ServiceResources } from './service-lifecycle-types.js';

export interface ManagedProcessOptions {
  readonly implementationId: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly storage?: ServiceStorage;
  readonly resources?: ServiceResources;
  readonly ready: (context: ServiceLifecycleContext) => Promise<boolean>;
  readonly health?: (context: ServiceLifecycleContext) => Promise<JsonValue>;
}

export type ProcessIdentity = { pid: number; startTime: string; bootId: string };

const execute = promisify(execFile);

async function darwinProcessIdentity(pid: number): Promise<ProcessIdentity | undefined> {
  // The system JavaScript Objective-C bridge can query libproc without a
  // build toolchain. PROC_PIDTBSDINFO (3) returns the 136-byte proc_bsdinfo.
  const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
    ObjC.import('Foundation');
    ObjC.bindFunction('proc_pidinfo', ['int', ['int', 'int', 'uint64', 'void *', 'int']]);
    function run(argv) {
      const data = $.NSMutableData.dataWithLength(136);
      const size = $.proc_pidinfo(Number(argv[0]), 3, 0, data.mutableBytes, 136);
      return size === 136 ? ObjC.unwrap(data.base64EncodedStringWithOptions(0)) : 'unavailable';
    }
  `, '--', String(pid)], { timeout: 2_000, maxBuffer: 4096, env: { PATH: '/usr/bin:/bin' } });
  if (stdout.trim() === 'unavailable') {
    // An inaccessible process is not confirmed absent and must not be replaced.
    try { process.kill(pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return undefined; }
    throw new Error('Managed process identity cannot be verified');
  }
  const data = Buffer.from(stdout.trim(), 'base64');
  if (data.length !== 136 || data.readUInt32LE(12) !== pid) throw new Error('Invalid managed process identity');
  if (data.readUInt32LE(4) === 5) return undefined; // SZOMB
  const seconds = data.readBigUInt64LE(120);
  const microseconds = data.readBigUInt64LE(128);
  if (seconds === 0n || microseconds >= 1_000_000n) throw new Error('Invalid managed process start time');
  return { pid, startTime: `${seconds}.${microseconds.toString().padStart(6, '0')}`, bootId: darwinBootSession() };
}

export async function processIdentity(pid: number): Promise<ProcessIdentity | undefined> {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff) throw new Error('Invalid managed process PID');
  if (process.platform === 'darwin') return darwinProcessIdentity(pid);
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(error => {
    const code = (error as NodeJS.ErrnoException).code;
    // Linux can remove the process between opening stat and reading it.
    if (code === 'ENOENT' || code === 'ESRCH') return undefined;
    throw error;
  });
  if (stat === undefined) return undefined;
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (fields[0] === 'Z') return undefined;
  const bootId = await readFile('/proc/sys/kernel/random/boot_id', 'utf8');
  return { pid, startTime: fields[19], bootId: bootId.trim() };
}

export async function matchProcessIdentity(prior: ProcessIdentity): Promise<ProcessIdentity | undefined> {
  const current = await processIdentity(prior.pid);
  if (current && (current.startTime !== prior.startTime || current.bootId !== prior.bootId)) throw new Error('Managed process identity changed');
  return current;
}

export async function stopManagedProcess(prior: ProcessIdentity, signal: AbortSignal): Promise<void> {
  if (!await matchProcessIdentity(prior)) return;
  signal.throwIfAborted();
  try { process.kill(prior.pid, 'SIGTERM'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  const deadline = Date.now() + 5_000;
  while (await matchProcessIdentity(prior)) {
    if (signal.aborted || Date.now() >= deadline) throw new Error('Managed process termination is pending');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

function resourceIdentity(context: ServiceLifecycleContext): ProcessIdentity | undefined {
  const resource = context.resource;
  if (!resource || typeof resource !== 'object' || Array.isArray(resource)) return undefined;
  if (typeof resource.pid !== 'number' || typeof resource.startTime !== 'string' || typeof resource.bootId !== 'string') return undefined;
  return resource as ProcessIdentity;
}

/** Same-host process ownership with argv execution and PID reuse protection. */
export function managedProcessLifecycle(options: ManagedProcessOptions): ServiceLifecycle {
  options = { ...options, args: [...options.args ?? []], cwd: resolve(options.cwd ?? process.cwd()),
    env: Object.fromEntries(Object.entries({ ...process.env, ...options.env }).filter((entry): entry is [string, string] => entry[1] !== undefined).sort(([a], [b]) => a.localeCompare(b))),
    storage: options.storage && structuredClone(options.storage), resources: options.resources && structuredClone(options.resources),
  };
  const configurationFingerprint = 'process:' + createHash('sha256').update(JSON.stringify({
    command: options.command, args: options.args, cwd: options.cwd, env: options.env,
    storage: options.storage, resources: options.resources,
    ready: options.ready.toString(), health: options.health?.toString(),
  })).digest('hex');
  let child: ChildProcess | undefined;
  return {
    ownership: 'managed', implementationId: options.implementationId, configurationFingerprint, storage: options.storage, resources: options.resources,
    validate(resources) {
      if (process.platform !== 'linux' && process.platform !== 'darwin') throw new Error('Managed process identity requires Linux or macOS');
      if (!isAbsolute(options.command) || !options.implementationId) throw new Error('Managed process requires an absolute executable and implementation ID');
      if (resources && Object.keys(resources).length) throw new Error('This process backend does not enforce CPU or memory limits');
    },
    async prepare(context) {
      if (context.resource) {
        const prior = resourceIdentity(context);
        if (!prior) throw new Error('Managed process resource identity is unavailable');
        const current = await processIdentity(prior.pid);
        if (current) throw new Error('Previous process must be confirmed stopped before a new process starts');
      }
      child = spawn(options.command, [...options.args ?? []], {
        cwd: options.cwd, env: options.env,
        stdio: 'ignore', shell: false,
      });
      // Attach error handling before yielding to avoid an unhandled failed-exec event.
      const started = new Promise<void>((resolve, reject) => {
        child!.once('spawn', resolve);
        child!.once('error', reject);
      });
      await started;
      const identity = child.pid && await processIdentity(child.pid);
      if (!identity) throw new Error('Process exited before ownership could be recorded');
      context.recordResource(identity);
    },
    async ready(context) {
      const prior = resourceIdentity(context);
      if (!prior) return false;
      const current = await processIdentity(prior.pid);
      if (!current || current.startTime !== prior.startTime || current.bootId !== prior.bootId) return false;
      if (!await options.ready(context)) return false;
      const confirmed = await processIdentity(prior.pid);
      return confirmed?.startTime === prior.startTime && confirmed.bootId === prior.bootId;
    },
    ...(options.health ? { health: options.health } : {}),
    async stop(context) {
      const prior = resourceIdentity(context);
      if (!prior) {
        if (context.resource) throw new Error('Managed process identity cannot be verified');
        return;
      }
      await stopManagedProcess(prior, context.signal);
      child = undefined;
    },
    async restore(context) {
      if (context.storage) {
        try { await access(context.storage.path); }
        catch { return 'blocked'; }
      }
      const prior = resourceIdentity(context);
      if (!prior) return context.resource || context.state === 'starting' ? 'blocked' : 'stopped';
      const current = await processIdentity(prior.pid);
      if (!current) return 'stopped';
      if (current.startTime !== prior.startTime || current.bootId !== prior.bootId) return 'blocked';
      return await options.ready(context) ? 'ready' : 'blocked';
    },
  };
}
