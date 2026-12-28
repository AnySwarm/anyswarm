import { createHost, defineSwarm } from '@anyswarm/core';
import type { Lease } from '@anyswarm/core/adapters';
import type { Agent, AgentPort, Handle, Status } from '@anyswarm/core/build';
import {
  sessionProfile, type ExecutionEnvironment, type NativeInput, type NativeSettings,
  type SessionCommand, type SessionEvent,
} from '@anyswarm/core/sessions';
import { MemberFailure, request, stopWhenQuiet } from '../../examples/swarm-program/expressiveness/common.js';
import type { Role, Trial } from '../../examples/swarm-program/expressiveness/live/trial.js';
import type { Event } from './checks/types.js';
import { sha256, type trialRoute } from './route.js';

interface Seat {
  agent: Agent;
  role: string;
  lease: Lease;
  signal: AbortSignal;
}

export interface TrialDeployment {
  environment: ExecutionEnvironment;
  route: Awaited<ReturnType<typeof trialRoute>>;
  backend: NativeSettings['backend'];
  model: string;
  effort: string;
  command?: SessionCommand;
  binary?: string;
  module?: string;
  durationMs: number;
  dropFirstWriteReply?: boolean;
  captureCommands?: boolean;
  /** Trusted fault instrumentation only, never sent to a native client. */
  delayWrite?(port: AgentPort): AgentPort;
  prepare?(seat: Seat): Promise<void>;
  opened?(handle: Handle, startedAt: number): void;
  betweenTurns?(seat: Seat): Promise<void>;
  stopped?(agent: Agent): Promise<void>;
  trace?(event: Event): void;
}

export interface RunEvidence {
  record: string;
  events: Event[];
  resources: { agent: string; lease: string; at: number; status: 'allocated' | 'stopped' | 'released' }[];
  files: { agent: string; path: string; content: string }[];
  receipts: Status[];
  startedAt: number;
  endedAt: number;
  durationMs: number;
  backend: string;
  model: string;
  effort: string;
  dropped?: string;
  errors: string[];
}

/** Keep application prompts, provider request bodies and native events out of the public Record. */
export async function runTrial(trial: Trial, deploy: TrialDeployment): Promise<RunEvidence> {
  const { environment, route, backend, model, effort, durationMs } = deploy;
  const data: RunEvidence = {
    record: '', events: [], resources: [], files: [], receipts: [], errors: [],
    startedAt: 0, endedAt: 0, durationMs, backend, model, effort,
  };
  const leaseId = (l: Lease) => sha256(JSON.stringify([l.deployment, l.resourceKey, l.generation]));
  const owners = new Map<string, Agent>();
  const stopped = new Set<string>();
  const publications = new Set<string>();
  function deployment(name: string, role: Role) {
    const owned: ExecutionEnvironment = {
      ...environment,
      provider: {
        ...environment.provider,
        async allocate(agent, req, signal) {
          const lease = await environment.provider.allocate(agent, req, signal);
          const key = leaseId(lease);
          owners.set(key, agent);
          data.resources.push({ agent: agent.id, lease: key, at: Date.now(), status: 'allocated' });
          await deploy.prepare?.({ agent, role: name, lease, signal });
          return lease;
        },
        async release(lease, req) {
          const key = leaseId(lease);
          const agent = owners.get(key);
          const result = await environment.provider.release(lease, req);
          if (result === 'released' && agent)
            data.resources.push({ agent: agent.id, lease: key, at: Date.now(), status: 'released' });
          return result;
        },
      },
      async execute(lease, command, io) {
        const { self, activation } = JSON.parse(io.input) as NativeInput;
        try {
          const state = await environment.execute(lease, command, {
            ...io,
            async onLine(line) {
              const reply = await io.onLine(line);
              if (!deploy.dropFirstWriteReply || !reply || data.dropped) return reply;
              const response = JSON.parse(reply);
              if (response.ok && response.effect === 'committed' && response.operationId) {
                // Drop the original receipt only on the return path. The next
                // model action must actually retry or independently reconcile.
                data.dropped = response.operationId;
                return JSON.stringify({ type: 'result', id: response.id, ok: false, code: 'UNKNOWN' });
              }
              return reply;
            },
          });
          if (state === 'settled' && !io.signal.aborted && deploy.betweenTurns) {
            try {
              await deploy.betweenTurns({ agent: self, role: name, lease, signal: io.signal });
            } catch {
              data.errors.push('Post-turn inspection failed for ' + activation.id);
              return 'failed';
            }
          }
          return state;
        } finally {
          route.revoke(activation.id);
        }
      },
      async stop(lease) {
        const key = leaseId(lease);
        const agent = owners.get(key);
        const status = await environment.stop(lease);
        if (status !== 'stopped' || !agent || stopped.has(key)) return status;
        await deploy.stopped?.(agent);
        data.resources.push({ agent: agent.id, lease: key, at: Date.now(), status });
        stopped.add(key);
        for (const path of [...role.files ?? [], ...role.optionalFiles ?? []]) {
          try {
            const bytes = await environment.readFile(lease, path, 32768);
            data.files.push({ agent: agent.id, path, content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
          } catch {
            if (role.files?.includes(path)) data.errors.push('Missing frozen file ' + path + ' for ' + agent.id);
          }
        }
        return status;
      },
    };
    const profile = sessionProfile({
      environment: owned, command: deploy.command, tools: role.tools, stopMs: 30_000,
      settings: (agent, activation) => ({
        backend, model, effort, binary: deploy.binary, module: deploy.module, workspace: role.workspace,
        captureCommands: deploy.captureCommands,
        apiKey: route.issue(agent.id, activation.id), baseUrl: route.baseUrl, instructions: role.instructions,
      }),
      observe(event: SessionEvent) {
        const row = { ...event, seq: data.events.length, at: Date.now(), role: name };
        data.events.push(row);
        if (event.type === 'result' && event.effect === 'committed' && event.operationId)
          publications.add(event.operationId);
        deploy.trace?.(row);
      },
    });
    if (deploy.delayWrite) {
      const dispatch = profile.executor.dispatch;
      profile.executor.dispatch = (activation, a, cause, port, signal, settle) => {
        return dispatch(activation, a, cause, deploy.delayWrite!(port), signal, settle);
      };
    }
    return { ...profile, delegable: role.delegable };
  }
  const profiles = Object.fromEntries(Object.entries(trial.roles).map(([name, role]) => [name, deployment(name, role)]));
  const host = createHost({ profiles, managed: trial.managed, attached: trial.attached, cleanupMs: 60_000, window: 16384 });
  const program = defineSwarm<null>({
    ...trial.program,
    async setup(s, input) {
      await trial.program.setup(s, input);
      data.startedAt = route.start(durationMs);
      deploy.opened?.(handle, data.startedAt);
    },
  });
  const handle: Handle = await host.start(program, null, {
    ...trial.limits, deadlineMs: durationMs + 180_000,
    turnMs: Math.min(trial.limits.turnMs ?? durationMs, durationMs),
  }, request('start'));
  const expire = () => { void handle.stop(request('end-of-window')); };
  route.signal.addEventListener('abort', expire, { once: true });
  try {
    if (!trial.program.controller) await stopWhenQuiet(handle);
    await handle.result();
  } catch (error) {
    if (error instanceof MemberFailure) data.errors.push(error.message);
    else {
      data.errors.push('Trial did not settle cleanly');
      await handle.stop(request('operator-stop-on-failure'));
    }
  } finally {
    route.signal.removeEventListener('abort', expire);
    route.seal();
  }
  const report = await handle.result();
  data.endedAt = Date.now();
  if (report.resources === 'pending' || report.execution === 'unknown')
    await handle.reconcile(request('confirm'));
  for (const operationId of publications) {
    try { data.receipts.push(await handle.lookup({ operationId })); }
    catch { data.errors.push('Missing receipt ' + operationId); }
  }
  data.record = new TextDecoder().decode(await handle.exportRecord());
  const { facts } = JSON.parse(data.record) as { facts: import('@anyswarm/core/build').Fact[] };
  if (!trial.program.controller) for (const fact of facts) {
    if (fact.kind === 'run.closing') break;
    if (fact.kind !== 'activation.failed' || !fact.subject) continue;
    const frames = data.events.filter(e => e.activation.id === fact.subject!.id);
    if (frames.some(e => e.type === 'input') && !frames.some(e => e.type === 'final'))
      data.errors.push('No final observed for failed activation ' + fact.subject.id);
  }
  return data;
}
