import { createHost } from '@anyswarm/core/run';
import { localWorktree, type SessionEvent } from '@anyswarm/core/sessions';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { controlledResponses, prompts, replies, type ModelInput } from '../loopback.js';
import { teamSessionProfile } from '../../../../examples/swarm-program/expressiveness/reference/teams/profiles.js';
import { teamsTrial } from '../../../../examples/swarm-program/expressiveness/reference/teams/program.js';
import { request } from '../../../../examples/swarm-program/expressiveness/common.js';
import type {
  Message,
  ModelDelivery,
} from '../../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';

type Input = {
  lead: string;
  members: string[];
  scenario: string;
  sender?: string;
  target?: string;
  body?: string;
  outcome?: { status: string; text?: string; error?: string };
  approve?: boolean;
  reason?: string;
};
function structuredMessages(body: ModelInput) {
  const rows: Message[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      try {
        visit(JSON.parse(value));
      } catch {}
      return;
    }
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    if (value && typeof value === 'object') {
      const row = value as Record<string, unknown>;
      if (typeof row.from === 'string' && typeof row.kind === 'string' && typeof row.body === 'string')
        rows.push({ from: row.from, kind: row.kind, body: row.body });
      else for (const child of Object.values(row)) visit(child);
    }
  };
  visit(body.input);
  return rows;
}
/** Failure, notification and shutdown evidence observes actual native request
 * bodies and actual native process settlement. No projected inbox is passed off
 * as a model observation. */
export async function observedScenario(input: Input, work: string) {
  if (!process.env.FIDELITY_CODEX)
    return {
      blocked: 'FIDELITY_CODEX must identify the native Codex ELF',
      events: [],
      raw: { reason: 'Native client unavailable' },
    };
  await mkdir(work, { recursive: true, mode: 0o700 });
  const lead = input.lead,
    sender =
      input.scenario === 'notification'
        ? input.members[0]
        : input.scenario === 'shutdown'
          ? lead
          : input.sender!;
  const recipient = input.scenario === 'notification' ? lead : input.target!;
  const observer = input.scenario === 'shutdown' ? lead : recipient;
  const names = new Map<string, string>(),
    nativeEvents: SessionEvent[] = [],
    observations: ModelDelivery[] = [];
  const stages = new Map<string, number>(),
    settlements = new Map<string, number>();
  const recipientIdle = Promise.withResolvers<void>(),
    observed = Promise.withResolvers<void>(),
    exited = Promise.withResolvers<void>();
  const trial = teamsTrial({
    ...input,
    autoDelivery: true,
    onStopped: (name) => {
      if (name === recipient) exited.resolve();
    },
    onMember: (name, agent) => names.set(agent.id, name),
    initial: Object.fromEntries(
      [lead, ...input.members].map((actor) => [
        actor,
        { actor, goal: 'Perform independent assigned work and respond to addressed messages.' },
      ]),
    ),
  });
  if (input.scenario === 'write_failure') trial.workspace.failWrites = true;
  let failed: unknown,
    recovered: unknown,
    beforeRecovery: unknown,
    shutdownRequest: unknown,
    decision: unknown,
    continued: unknown = null;
  const recordObservation = (actor: string, body: ModelInput) => {
    const messages = structuredMessages(body).filter((row) =>
      input.scenario === 'shutdown'
        ? row.kind === 'shutdown_response'
        : input.scenario === 'notification'
          ? row.kind === 'notification' && row.from === sender
          : row.body === input.body,
    );
    if (actor === observer && messages.length && !observations.length) {
      observations.push({ actor, boundary: 'idle', messages });
      observed.resolve();
    }
  };
  const endpoint = await controlledResponses(
    async (body) => {
      const text = prompts(body).join('\n');
      const actor = [lead, ...input.members].find((name) => text.includes('"actor":"' + name + '"'));
      if (!actor) throw Error('Native actor identity missing');
      const stage = stages.get(actor) ?? 0;
      stages.set(actor, stage + 1);
      recordObservation(actor, body);
      if (input.scenario === 'write_failure' && actor === sender) {
        if (stage === 0) {
          await recipientIdle.promise;
          return { name: 'team_send', args: { target: recipient, body: input.body } };
        }
        if (stage === 1) {
          failed = replies(body).at(-1)?.value;
          beforeRecovery = {
            mailboxRows: trial.workspace.mailboxes.get(recipient)!.length,
            modelRequests: observations.length,
          };
          trial.workspace.failWrites = false;
          return { name: 'team_send', args: { target: recipient, body: input.body } };
        }
        if (stage === 2) {
          recovered = replies(body).at(-1)?.value;
          return 'The recovered mailbox append was acknowledged.';
        }
      }
      if (input.scenario === 'notification' && actor === sender && stage === 0) {
        await recipientIdle.promise;
        if (input.outcome?.status === 'failed') {
          throw Error(input.outcome.error ?? 'Controlled request failed');
        }
        return input.outcome?.text ?? 'Independent work completed.';
      }
      if (input.scenario === 'shutdown') {
        if (actor === lead) {
          if (stage === 0) {
            await recipientIdle.promise;
            return {
              name: 'team_shutdown_request',
              args: { target: recipient, reason: 'Please shut down when safe.' },
            };
          }
          if (stage === 1) {
            shutdownRequest = replies(body).at(-1)?.value;
            if (!input.approve)
              return { name: 'team_create', args: { task: { id: 'continue-task', depends: [] } } };
          }
          return 'Lead received the shutdown negotiation outcome.';
        }
        if (actor === recipient) {
          const messages = structuredMessages(body);
          if (messages.some((row) => row.kind === 'shutdown_request')) {
            if (stage === 1)
              return {
                name: 'team_shutdown_response',
                args: { approve: input.approve, reason: input.reason },
              };
            if (stage === 2) {
              decision = replies(body).at(-1)?.value;
              if (!input.approve) return { name: 'team_claim', args: { task: 'continue-task' } };
              return 'I approve shutdown; current checkpoint is published.';
            }
            if (stage === 3) {
              continued = replies(body).at(-1)?.value;
              return 'I declined shutdown and continued the permitted task.';
            }
          }
        }
      }
      return 'Independent member is idle.';
    },
    80,
    false,
  );
  const environment = localWorktree({ root: join(work, 'native-leases') });
  const profiles = Object.fromEntries(
    Object.entries(trial.roles).map(([role, spec]) => {
      const options = {
        environment,
        settings: {
          backend: 'codex' as const,
          model: 'fidelity-native',
          effort: 'medium',
          baseUrl: endpoint.baseUrl,
          apiKey: 'local-only',
          binary: process.env.FIDELITY_CODEX,
          workspace: 'tools-only' as const,
          instructions: spec.instructions,
        },
        tools: spec.tools,
        observe(event: SessionEvent) {
          nativeEvents.push(event);
        },
      };
      const profile = teamSessionProfile(trial.workspace, options, (agent) => names.get(agent.id)!, {
        notify: input.scenario === 'notification',
        // This gateway is local and its sole intentional failure belongs to the sender.
        // Never synthesize a failure from the input when the native worker succeeds.
        publicFailure: (actor) =>
          actor === sender && endpoint.trace.errors.length === 1 ? endpoint.trace.errors[0] : undefined,
      });
      const dispatch = profile.executor.dispatch;
      profile.executor.dispatch = (activation, agent, cause, port, signal, onSettled) =>
        dispatch(activation, agent, cause, port, signal, (state) => {
          const actor = names.get(agent.id)!;
          const count = (settlements.get(actor) ?? 0) + 1;
          settlements.set(actor, count);
          if (actor === recipient && count === 1) recipientIdle.resolve();
          onSettled?.(state);
          if (input.scenario === 'shutdown' && actor === recipient && count === 2) {
            if (!input.approve) exited.resolve();
          }
        });
      return [role, profile];
    }),
  );
  const host = createHost({ managed: trial.managed, profiles });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 20_000, deadlineMs: 45_000 },
    request('observed-team'),
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      observed.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Expected native recipient observation absent')), 25_000);
      }),
    ]);
    if (input.scenario === 'shutdown') await exited.promise;
    // Let the observing native activation finish its current output boundary.
    const snap = await handle.snapshot();
    if (!(snap.state as { quiescent: boolean }).quiescent)
      for await (const fact of handle.watch(handle.run, { after: snap.cursor })) {
        if (fact.kind === 'run.quiescent') break;
      }
    await handle.stop(request('complete'));
    const report = await handle.result();
    const events =
      input.scenario === 'write_failure'
        ? [
            { key: 'failed', value: failed },
            { key: 'beforeRecovery', value: beforeRecovery },
            { key: 'recovered', value: recovered },
            {
              key: 'afterRecovery',
              value: {
                mailboxRows: trial.workspace.mailboxes.get(recipient)!.length,
                modelInputs: observations,
              },
            },
          ]
        : input.scenario === 'notification'
          ? [
              {
                key: 'delivery',
                value: {
                  status: trial.workspace.notices.some(
                    (row) => row.message.from === sender && row.message.kind === 'notification',
                  )
                    ? 'sent'
                    : 'failed',
                  target: lead,
                },
              },
              { key: 'leadInputs', value: observations },
            ]
          : [
              { key: 'request', value: shutdownRequest },
              { key: 'decision', value: decision },
              {
                key: 'memberState',
                value: {
                  live: trial.workspace.live.has(recipient),
                  process: trial.workspace.live.has(recipient) ? 'running' : 'exited',
                  continued,
                },
              },
              { key: 'leadInputs', value: observations },
            ];
    if (report.execution !== 'stopped' || report.resources !== 'released')
      throw Error('Native scenario resources unreleased');
    return {
      events,
      raw: {
        nativeEvents,
        requests: endpoint.trace.requests,
        decisions: endpoint.trace.decisions,
        errors: endpoint.trace.errors,
        settlements: Object.fromEntries(settlements),
        calls: trial.workspace.calls,
        resources: report.resources,
        execution: report.execution,
      },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } catch (error) {
    await writeFile(
      join(work, 'observed-failure.json'),
      JSON.stringify(
        {
          error: String(error),
          snapshot: await handle.snapshot(),
          nativeEvents,
          trace: endpoint.trace,
          calls: trial.workspace.calls,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    clearTimeout(timer);
    recipientIdle.resolve();
    await handle.stop(request('cleanup'));
    await endpoint.close();
  }
}
