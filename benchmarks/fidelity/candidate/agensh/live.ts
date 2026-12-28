import { windows } from '../../live/types.js';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import type { Lease } from '@anyswarm/core/adapters';
import type { Agent, Json } from '@anyswarm/core/build';
import {
  sessionProfile,
  type ExecutionEnvironment,
  type NativeInput,
  type SessionCommand,
  type SessionEvent,
} from '@anyswarm/core/sessions';
import type { trialRoute } from '../../../expressiveness/route.js';
import { AgenshSystem } from '../../../../examples/swarm-program/expressiveness/reference/agensh/system.js';
import {
  IdentityDirectory,
  api,
  type PlatformConfig,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
import type { AgenshPrompts } from '../../../../examples/swarm-program/expressiveness/reference/agensh/instructions.js';
import { RunClock } from '../../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
/** Routing sees the original turn before deployment adapters encode stdin. */
export function routeEnvironment(
  environment: ExecutionEnvironment,
  revoke: (activation: string) => void,
): ExecutionEnvironment {
  return {
    ...environment,
    async execute(lease, command, io) {
      const input=io.start;
      if(!input)throw Error('Missing trusted session start');
      try {
        return await environment.execute(lease, command, io);
      } finally {
        revoke(input.activation.id);
      }
    },
  };
}
export type AgenshLiveOptions = {
  traffic: 'controlled' | 'model';
  directory: string;
  environment: ExecutionEnvironment;
  route: Awaited<ReturnType<typeof trialRoute>>;
  services: PlatformConfig;
  clientServices?: { gitea: string; mattermost: string };
  task: { id: string; brief: string };
  model: string;
  effort: string;
  instructions?: string;
  prompts?: AgenshPrompts;
  binary?: string;
  command?: SessionCommand;
  durationMs?: number;
  seats?: number;
  staggerMs?: number;
  tickMs?: number;
  clockSpeed?: number;
  freeze?: (cutoff: number) => Promise<Json>;
  prepare?: (agent: Agent, lease: Lease, signal: AbortSignal) => Promise<void>;
  observe?: (event: Record<string, unknown>) => void;
};
export type AgenshLiveResult = {
  traffic: 'controlled' | 'model';
  task: string;
  startedAt: number;
  endedAt: number;
  logicalDeadline: number;
  admissionCutoff: number;
  durationMs: number;
  clockSpeed: number;
  record: string;
  frozen: Json;
  ledger: Record<string, unknown>[];
  events: Record<string, unknown>[];
  report: Awaited<ReturnType<Awaited<ReturnType<ReturnType<typeof createHost>['start']>>['result']>>;
  errors: string[];
};
export function agenshTiming(
  options: Pick<AgenshLiveOptions, 'durationMs' | 'clockSpeed' | 'seats' | 'traffic'>,
) {
  const duration = options.durationMs ?? (options.traffic === 'model' ? windows.A * 60_000 : 3600000),
    speed = options.clockSpeed ?? 1,
    seats = options.seats ?? 4;
  if (
    !Number.isFinite(speed) ||
    speed < 1 ||
    duration < 1 ||
    duration > 3600000 ||
    seats < 1 ||
    seats > 4 ||
    !Number.isInteger(seats) ||
    (options.traffic === 'model' && (speed !== 1 || duration !== windows.A * 60_000 || seats !== 4))
  )
    throw Error('Invalid live Agensh work window');
  return { duration, speed, seats };
}

/** SHA response and archive readiness are different observable boundaries. */
export async function captureAgenshDeadline(options: {
  directory: string;
  cutoff: number;
  now: () => number;
  services: Pick<PlatformConfig, 'gitea' | 'organization' | 'gitAuthorization'>;
}) {
  const captureStartedAt = options.now();
  const branch = await api<{ commit: { id: string } }>(
    options.services.gitea,
    '/api/v1/repos/' + options.services.organization + '/main/branches/main',
    'GET',
    undefined,
    options.services.gitAuthorization,
  );
  const shaRespondedAt = options.now(),
    head = branch.value.commit.id;
  const response = await fetch(
    options.services.gitea +
      '/api/v1/repos/' +
      options.services.organization +
      '/main/archive/' +
      head +
      '.tar.gz',
    { headers: { authorization: options.services.gitAuthorization }, signal: AbortSignal.timeout(60000) },
  );
  if (!response.ok) throw Error('Deadline archive download failed ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer()),
    path = join(options.directory, 'deadline-submission.tar.gz');
  await writeFile(path, bytes, { mode: 0o600 });
  const sha256 = createHash('sha256').update(bytes).digest('hex'),
    archiveReadyAt = options.now();
  return {
    head,
    archive: path,
    sha256,
    bytes: bytes.length,
    cutoff: options.cutoff,
    captureStartedAt,
    shaRespondedAt,
    archiveReadyAt,
    /** Legacy capturedAt measured archive readiness, never SHA response. */ capturedAt: archiveReadyAt,
  };
}

/** Formal caller supplies registration, actual model route and isolated task
 * image. This function never chooses an upstream or imports evaluator material. */
export async function runAgenshLive(options: AgenshLiveOptions): Promise<AgenshLiveResult> {
  const { duration, speed, seats } = agenshTiming(options);
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  const events: Record<string, unknown>[] = [],
    ledger: Record<string, unknown>[] = [],
    errors: string[] = [],
    secrets = new Set<string>([options.services.gitAuthorization, options.services.mmAuthorization]);
  let startedAt = Date.now();
  const now = () => startedAt + (Date.now() - startedAt) * speed;
  const identities = new IdentityDirectory(
    join(options.directory, 'identities.sqlite'),
    options.services,
    new RunClock(startedAt, duration),
  );
  const observe = (event: Record<string, unknown>) => {
    let encoded = JSON.stringify(event);
    for (const value of secrets) if (value) encoded = encoded.replaceAll(value, '[scoped credential]');
    const clean = JSON.parse(encoded) as Record<string, unknown>;
    events.push(clean);
    options.observe?.(clean);
  };
  let system: AgenshSystem | undefined,
    handle: Awaited<ReturnType<ReturnType<typeof createHost>['start']>> | undefined,
    frozen: Json = null;
  let freezePromise: Promise<Json> | undefined;
  const capture = () =>
    (freezePromise ??= (async () => {
      const cutoff = identities.clock.end;
      options.route.seal();
      if (options.freeze) return options.freeze(cutoff);
      return captureAgenshDeadline({ directory: options.directory, cutoff, now, services: options.services });
    })());
  const cutoff = () => {
    void capture().catch((error) =>
      errors.push(error instanceof Error ? error.message : 'Deadline capture failed'),
    );
  };
  try {
    system = new AgenshSystem({
      directory: options.directory,
      identities,
      slots: Array.from(
        { length: seats },
        (_, i) => (options.prompts ? options.services.organization + '-' : '') + 'worker' + (i + 1),
      ),
      brief: options.task.brief,
      prompts: options.prompts,
      clientServices: options.clientServices,
      now,
      staggerMs: options.staggerMs,
      tickMs: options.tickMs,
      freeze: async () => {
        frozen = await capture();
        return frozen;
      },
      observe,
    });
    await system.open();
    for (const identity of system.generations.values()) {
      secrets.add(identity.gitToken);
      secrets.add(identity.mmToken);
      secrets.add(identity.password);
    }
    startedAt = options.route.start(duration / speed);
    identities.begin(new RunClock(startedAt, duration));
    options.route.signal.addEventListener('abort', cutoff, { once: true });
    const base = options.environment,
      owners = new Map<string, Agent>(),
      leaseKey = (lease: Lease) => createHash('sha256').update(JSON.stringify(lease)).digest('hex');
    const environment: ExecutionEnvironment = {
      ...base,
      provider: {
        ...base.provider,
        async allocate(agent, request, signal) {
          const lease = await base.provider.allocate(agent, request, signal),
            key = leaseKey(lease);
          owners.set(key, agent);
          ledger.push({ kind: 'resource.allocated', at: now(), agent: agent.id, lease: key });
          await options.prepare?.(agent, lease, signal);
          return lease;
        },
        async release(lease, request) {
          const result = await base.provider.release(lease, request);
          ledger.push({
            kind: 'resource.release',
            at: now(),
            agent: owners.get(leaseKey(lease))?.id ?? 'unknown',
            lease: leaseKey(lease),
            result,
          });
          return result;
        },
      },
      async stop(lease) {
        const result = await base.stop(lease);
        ledger.push({
          kind: 'resource.stop',
          at: now(),
          agent: owners.get(leaseKey(lease))?.id ?? 'unknown',
          lease: leaseKey(lease),
          result,
        });
        return result;
      },
    };
    const requestedCommand = options.command ?? {
        command: process.execPath,
        args: [
          fileURLToPath(
            new URL(
              '../../../../examples/swarm-program/expressiveness/reference/agensh/native-worker.js',
              import.meta.url,
            ),
          ),
        ],
      },
      nativeCommand = { ...requestedCommand, env: { ...requestedCommand.env, AGENSH_ALLOW_REMOTE: '1' } };
    const appEnvironment = routeEnvironment(system.environment(environment), (key) =>
        options.route.revoke(key),
      ),
      profile = sessionProfile({
        environment: appEnvironment,
        command: nativeCommand,
        settings: (agent, activation) => {
          const identity = system!.members.get(agent.id);
          if (identity) {
            secrets.add(identity.gitToken);
            secrets.add(identity.mmToken);
            secrets.add(identity.password);
          }
          const key = options.route.issue(agent.id, activation.id);
          secrets.add(key);
          return {
            backend: 'codex',
            model: options.model,
            effort: options.effort,
            baseUrl: options.route.baseUrl,
            apiKey: key,
            binary: options.binary,
            workspace: 'writable',
            instructions: identity
              ? (system!.instructions(identity) ?? options.instructions)
              : options.instructions,
          };
        },
        tools: system.tools(),
        stopMs: 30000,
        observe: (event: SessionEvent) => observe({ ...event, kind: 'session.' + event.type, at: now() }),
      });
    const host = createHost({
        profiles: { member: profile },
        attached: system.attached(),
        cleanupMs: 60000,
        window: 65536,
      }),
      topology = system.program();
    handle = await host.start(
      topology.program,
      null,
      {
        maxMembers: seats,
        maxConcurrent: seats,
        maxQueue: seats,
        maxActivations: 1000000,
        maxSubscriptions: 0,
        maxRedeliveries: 0,
        turnMs: duration / speed,
        deadlineMs: duration / speed + 180000,
      },
      { requestId: 'agensh-live' },
    );
    const report = await handle.result();
    if (report.resources !== 'released' || report.execution !== 'stopped')
      errors.push('Host resources did not release');
    if (report.outcome !== 'completed') errors.push('Agensh controller did not complete the shared deadline');
    const bytes = await handle.exportRecord();
    if (openRecord(bytes).verify().verdict !== 'consistent') errors.push('Host record is not consistent');
    const result: AgenshLiveResult = {
      traffic: options.traffic,
      task: options.task.id,
      startedAt,
      endedAt: Date.now(),
      logicalDeadline: identities.clock.end,
      admissionCutoff: identities.clock.refreshUntil,
      durationMs: duration,
      clockSpeed: speed,
      record: Buffer.from(bytes).toString('utf8'),
      frozen,
      ledger,
      events,
      report,
      errors,
    };
    await writeFile(join(options.directory, 'live-result.json'), JSON.stringify(result), { mode: 0o600 });
    return result;
  } finally {
    options.route.signal.removeEventListener('abort', cutoff);
    options.route.seal();
    await handle?.stop({ requestId: 'live-final-cleanup' });
    try {
      await system?.close(true);
    } finally {
      identities.close();
    }
  }
}
