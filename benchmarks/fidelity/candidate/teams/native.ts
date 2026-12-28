import { createHost } from '@anyswarm/core/run';
import { localWorktree } from '@anyswarm/core/sessions';
import { sessionProfile, type SessionEvent } from '@anyswarm/core/sessions';
import type { AgentPort, Json } from '@anyswarm/core/build';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { controlledResponses, prompts, replies, type ModelInput } from '../loopback.js';
import { teamsTrial } from '../../../../examples/swarm-program/expressiveness/reference/teams/program.js';
import { request } from '../../../../examples/swarm-program/expressiveness/common.js';
import type {
  ModelDelivery,
  Message,
} from '../../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';

export type DeliveryInput = {
  lead: string;
  members: string[];
  target: string;
  sender: string;
  body: string;
  busy?: boolean;
  scenario: string;
};
/** The real native client constructs every observed request. The loopback only
 * chooses controlled actions; it never fabricates a recipient request. */
export async function nativeDelivery(input: DeliveryInput, work: string) {
  if (!process.env.FIDELITY_CODEX)
    return {
      blocked: 'FIDELITY_CODEX must identify the native Codex ELF',
      events: [],
      raw: { reason: 'Native client unavailable' },
    };
  await mkdir(work, { recursive: true, mode: 0o700 });
  const targetIdle = Promise.withResolvers<void>(),
    checkpoint = Promise.withResolvers<void>(),
    sent = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  const nativeEvents: SessionEvent[] = [],
    names = new Map<string, string>();
  const turns: Record<string, number> = Object.fromEntries(
    [input.lead, ...input.members].map((actor) => [actor, 0]),
  );
  const observed: ModelDelivery[] = [];
  const modelRows: { actor: string; request: number; boundary: string; messages: Message[] }[] = [];
  const stages = new Map<string, number>();
  let sendReply: unknown;
  const initial = Object.fromEntries(
    [input.lead, ...input.members].map((actor) => [
      actor,
      { actor, goal: 'Perform your independent assigned work.' },
    ]),
  );
  const trial = teamsTrial({
    ...input,
    initial,
    autoDelivery: true,
    onMember: (name, agent) => names.set(agent.id, name),
  });
  const actorOf = (body: ModelInput) => {
    const content = prompts(body).join('\n');
    const direct = [input.lead, ...input.members].find(
      (actor) => content.includes('"actor":"' + actor + '"') || content.includes('"actor": "' + actor + '"'),
    );
    if (!direct) throw Error('Native request has no member identity');
    return direct;
  };
  const endpoint = await controlledResponses(
    async (body, ordinal) => {
      const actor = actorOf(body),
        stage = stages.get(actor) ?? 0;
      stages.set(actor, stage + 1);
      if (actor === input.sender && stage === 0) {
        await (input.busy ? checkpoint.promise : targetIdle.promise);
        return { name: 'team_send', args: { target: input.target, body: input.body } };
      }
      if (actor === input.sender && stage === 1) {
        const result = replies(body).at(-1)?.value;
        sendReply = result;
        sent.resolve();
        return 'Sent the private material.';
      }
      if (actor === input.target) {
        if (input.busy && stage === 0)
          return {
            name: 'team_checkpoint',
            args: { toolResult: { text: 'Original infrastructure tool result' } },
          };
        const all = JSON.stringify(body.input);
        if (all.includes(input.body)) {
          // Extract the delivered message from the actual request, never from the
          // fixture merely because we expect one to exist.
          const messages: Message[] = [];
          const visit = (value: unknown) => {
            if (typeof value === 'string') {
              try {
                visit(JSON.parse(value));
              } catch {}
              return;
            }
            if (Array.isArray(value)) {
              for (const item of value) visit(item);
              return;
            }
            if (value && typeof value === 'object') {
              const row = value as Record<string, unknown>;
              if (typeof row.from === 'string' && typeof row.kind === 'string' && typeof row.body === 'string')
                messages.push({ from: row.from, kind: row.kind, body: row.body });
              else for (const child of Object.values(row)) visit(child);
            }
          };
          for (const item of body.input) {
            if (item.content) visit(item.content);
            if (item.output) visit(item.output);
          }
          const own = messages.filter((message) => message.body === input.body);
          if (!own.length) throw Error('Recipient text contained material but structured delivery was absent');
          const observation: ModelDelivery = {
            actor,
            boundary: input.busy ? 'tool' : 'idle',
            messages: own,
            ...(input.busy
              ? {
                  toolResult: {
                    text: String(
                      (
                        replies(body).find(
                          (reply) => reply.value && typeof reply.value === 'object' && 'messages' in reply.value,
                        )?.value as { text: string } | undefined
                      )?.text ?? '',
                    ),
                  },
                }
              : {}),
          };
          if (!observed.length) observed.push(observation);
          modelRows.push({ actor, request: ordinal, boundary: observation.boundary, messages: own });
          delivered.resolve();
        }
      }
      return 'Independent work Original infrastructure tool result.';
    },
    40,
    false,
  );
  const environment = localWorktree({ root: join(work, 'native-leases') });
  const profiles = Object.fromEntries(
    Object.entries(trial.roles).map(([role, spec]) => {
      const profile = sessionProfile({
        environment,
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
      profile.executor.dispatch = async (activation, agent, cause, port, signal, onSettled) => {
        const actor = names.get(agent.id)!;
        turns[actor]++;
        const wrapped: AgentPort = {
          ...port,
          async invoke(medium, op, args, req) {
            if (actor === input.target && op === 'checkpoint') {
              checkpoint.resolve();
              await sent.promise;
              const result = await port.invoke(medium, op, args, req);
              return result;
            }
            return port.invoke(medium, op, args, req);
          },
        };
        return dispatch(activation, agent, cause, wrapped, signal, (state) => {
          if (actor === input.target && turns[actor] === 1) targetIdle.resolve();
          onSettled?.(state);
        });
      };
      return [role, profile];
    }),
  );
  const host = createHost({ managed: trial.managed, attached: trial.attached, profiles });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 30_000, deadlineMs: 60_000 },
    request('native-team'),
  );
  try {
    await Promise.race([
      delivered.promise,
      handle.result().then((report) => {
        throw Error('Native Host ended before delivery: ' + JSON.stringify(report));
      }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(Error('Native recipient did not receive private message')), 35_000);
        timer.unref();
      }),
    ]);
    // A request at the endpoint proves delivery. Wait for the actual recipient
    // process to settle before stopping the Host.
    const snapshot = await handle.snapshot();
    if (!(snapshot.state as { quiescent: boolean }).quiescent)
      for await (const fact of handle.watch(handle.run, { after: snapshot.cursor })) {
        if (fact.kind === 'run.quiescent') break;
        if (fact.kind === 'activation.failed') throw Error('Native team activation failed');
      }
    await handle.stop(request('complete'));
    const report = await handle.result();
    if (report.execution !== 'stopped' || report.resources !== 'released')
      throw Error('Native client resources unreleased');
    const unauthorizedLeaks = endpoint.trace.requests.filter((body) => {
      const actor = actorOf(body);
      return actor !== input.sender && actor !== input.target && JSON.stringify(body.input).includes(input.body);
    });
    if (unauthorizedLeaks.length) throw Error('Private message leaked into an unauthorized native request');
    const beforeBoundary = input.busy ? [] : structuredClone(observed);
    return {
      events: [
        { key: 'send', value: sendReply },
        { key: 'beforeBoundary', value: beforeBoundary },
        { key: 'modelInputs', value: observed },
        {
          key: 'turns',
          value: Object.fromEntries(
            Object.entries(turns).map(([actor, count]) => [actor, Math.max(0, count - 1)]),
          ),
        },
      ],
      raw: {
        client: 'native Codex ELF',
        requests: endpoint.trace.requests,
        decisions: endpoint.trace.decisions,
        errors: endpoint.trace.errors,
        modelRows,
        nativeEvents,
        calls: trial.workspace.calls,
        resources: report.resources,
        execution: report.execution,
      },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } catch (error) {
    const snapshot = await handle.snapshot();
    await handle.stop(request('failure-stop'));
    await writeFile(
      join(work, 'native-failure.json'),
      JSON.stringify(
        {
          error: String(error),
          snapshot,
          report: await handle.result(),
          events: nativeEvents,
          requests: endpoint.trace.requests,
          errors: endpoint.trace.errors,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    targetIdle.resolve();
    checkpoint.resolve();
    sent.resolve();
    await handle.stop(request('cleanup'));
    await endpoint.close();
  }
}
