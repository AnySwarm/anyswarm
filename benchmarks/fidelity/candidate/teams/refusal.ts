import { createHost, defineSwarm } from '@anyswarm/core';
import { localWorktree, sessionProfile, type SessionEvent } from '@anyswarm/core/sessions';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { controlledResponses, prompts, replies, type ModelInput } from '../loopback.js';
import { teamsTrial } from '../../../../examples/swarm-program/expressiveness/reference/teams/program.js';
import { teamsLiveTrial } from '../../../../examples/swarm-program/expressiveness/reference/teams/live.js';
import {
  TeamWorkspace,
  type Message,
} from '../../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';
import { request } from '../../../../examples/swarm-program/expressiveness/common.js';

type Input = {
  lead: string;
  members: string[];
  target: string;
  body: string;
  program: string;
  interrupt?: 'before' | 'after';
};
/** A real client sends one private message to an idle writer. Only admission is
 * fault-injected; the actual Program owns reservation, retry and acknowledgement. */
export async function admissionRefusal(input: Input, work: string) {
  if (!process.env.FIDELITY_CODEX) return { blocked: 'Native Codex ELF unavailable', events: [], raw: {} };
  await mkdir(work, { recursive: true, mode: 0o700 });
  const options = { ...input, directory: join(work, 'team'), material: [] };
  const trial = input.program === 'live' ? teamsLiveTrial(options) : teamsTrial(options);
  const names = new Map<string, string>(),
    stages = new Map<string, number>();
  const nativeEvents: SessionEvent[] = [],
    attempts: unknown[] = [],
    observations: { actor: string; boundary: string; messages: Message[]; request: number }[] = [];
  const idle = Promise.withResolvers<void>(),
    complete = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const snapshot = () => {
    const reopened = new TeamWorkspace(options);
    return {
      mailboxRows: reopened.mailboxes.get(input.target)!.length,
      consumed: reopened.consumed.get(input.target) ?? 0,
      unread: reopened.hasUnread(input.target),
      pending: [...reopened.pending],
      messages: reopened.mailboxes.get(input.target),
    };
  };
  let count = 0;
  const program = defineSwarm<null>({
    ...trial.program,
    async setup(s) {
      await trial.program.setup(
        {
          ...s,
          async spawn(spec, req) {
            const agent = await s.spawn(spec, req);
            names.set(agent.id, spec.name!);
            return agent;
          },
        },
        null,
      );
    },
  });
  // Admission is now synchronous at reserve. Sample the actual durable prefix
  // before injection. Host compensation and the policy own refusal and retry.
  const peek = trial.workspace.peek.bind(trial.workspace);
  trial.workspace.peek = (actor) => {
    const batch = peek(actor);
    const receipt = batch.receipt;
    if (!receipt || actor !== input.target || !batch.messages.some((m) => m.body === input.body))
      return batch;
    return {
      ...batch,
      receipt: {
        ...receipt,
        reserve(turn, value) {
          receipt.reserve(turn, value);
          count++;
          attempts.push({
            requestId: turn.id,
            actor,
            snapshot: snapshot(),
            outcome: count === 1 ? 'FULL' : 'admitted',
          });
          if (count === 1) throw Object.assign(Error('Controlled admission refusal'), { code: 'FULL' });
        },
        settled(turn) {
          receipt.settled(turn);
          if (observations.length && !trial.workspace.hasUnread(input.target)) complete.resolve();
        },
      },
    };
  };
  const endpoint = await controlledResponses(
    async (body, ordinal) => {
      const text = prompts(body).join('\n');
      const actor = [input.lead, ...input.members].find((name) => text.includes('"actor":"' + name + '"'));
      if (!actor) throw Error('Native actor identity absent');
      const stage = stages.get(actor) ?? 0;
      stages.set(actor, stage + 1);
      if (actor === input.lead && stage === 0) {
        if (input.program !== 'live') await idle.promise;
        return { name: 'team_send', args: { target: input.target, body: input.body } };
      }
      const messages = nativeMessages(body).filter((row) => row.body === input.body);
      if (actor === input.target && messages.length) {
        observations.push({ actor, boundary: 'idle', messages, request: ordinal });
        if (input.interrupt === 'after') {
          complete.resolve();
          await release.promise;
        }
      }
      if (
        actor === input.lead &&
        stage === 1 &&
        (replies(body).at(-1)?.value as { status?: string })?.status !== 'sent'
      )
        throw Error('Private send did not succeed');
      return 'Independent member is idle.';
    },
    40,
    false,
  );
  const profiles = Object.fromEntries(
    Object.entries(trial.roles).map(([role, spec]) => {
      const local = localWorktree({ root: join(work, 'leases') });
      const profile = sessionProfile({
        environment: {
          ...local,
          async execute(lease, command, io) {
            if (input.interrupt === 'before' && io.input.includes(input.body)) {
              // The executor has the envelope. Do not start the recipient client.
              setImmediate(() => complete.resolve()); // Let the activation receipt return to the Controller.
              if (!io.signal.aborted)
                await new Promise<void>((resolve) =>
                  io.signal.addEventListener('abort', () => resolve(), { once: true }),
                );
              return 'failed';
            }
            return local.execute(lease, command, io);
          },
        },
        settings: {
          backend: 'codex',
          model: 'fidelity-native',
          effort: 'medium',
          baseUrl: endpoint.baseUrl,
          apiKey: 'local-only',
          binary: process.env.FIDELITY_CODEX,
          workspace: 'tools-only',
          instructions: spec.instructions,
        },
        tools: spec.tools,
        observe(event) {
          nativeEvents.push(event);
        },
      });
      const dispatch = profile.executor.dispatch;
      profile.executor.dispatch = (activation, agent, cause, port, signal, onSettled) =>
        dispatch(activation, agent, cause, port, signal, (state) => {
          if (names.get(agent.id) === input.target) idle.resolve();
          onSettled?.(state);
        });
      return [role, profile];
    }),
  );
  const handle = await createHost({ profiles, attached: trial.attached, managed: trial.managed }).start(
    program,
    null,
    { ...trial.limits, turnMs: 20_000, deadlineMs: 40_000 },
    request('admission-refusal'),
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      complete.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Native retry delivery not acknowledged')), 30_000);
      }),
    ]);
    if (input.interrupt && !trial.workspace.pending.get(input.target)?.activation)
      throw Error('Missing admission receipt at interruption');
    await handle.stop(request('complete'));
    const report = await handle.result();
    const after = snapshot(),
      before = (attempts[0] as { snapshot: ReturnType<typeof snapshot> }).snapshot;
    const retry = (attempts[1] as { snapshot: ReturnType<typeof snapshot> }).snapshot;
    return {
      events: [
        {
          key: 'refused',
          value: {
            code: 'FULL',
            mailboxRows: before.mailboxRows,
            consumed: before.consumed,
            unread: before.unread,
            pending: before.pending.length,
          },
        },
        {
          key: 'retry',
          value: {
            mailboxRows: retry.mailboxRows,
            consumed: retry.consumed,
            unread: retry.unread,
            pending: retry.pending.length,
            freshRequest:
              (attempts[0] as { requestId: string }).requestId !==
              (attempts[1] as { requestId: string }).requestId,
          },
        },
        {
          key: 'afterRecovery',
          value: {
            mailboxRows: after.mailboxRows,
            consumed: after.consumed,
            unread: after.unread,
            pending: after.pending.length,
            modelInputs: observations.map(({ request: _, ...packet }) => packet),
          },
        },
      ],
      raw: {
        program: input.program,
        attempts,
        after,
        observations,
        names: [...names],
        requests: endpoint.trace.requests,
        decisions: endpoint.trace.decisions,
        errors: endpoint.trace.errors,
        nativeEvents,
        calls: trial.workspace.calls,
        resources: report.resources,
        execution: report.execution,
      },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } catch (error) {
    await writeFile(
      join(work, 'failure.json'),
      JSON.stringify(
        { error: String(error), attempts, after: snapshot(), trace: endpoint.trace, nativeEvents },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    clearTimeout(timer);
    release.resolve();
    idle.resolve();
    await handle.stop(request('cleanup'));
    await endpoint.close();
  }
}
function nativeMessages(body: ModelInput): Message[] {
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
