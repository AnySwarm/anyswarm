import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost } from '@anyswarm/core/run';
import { localProvider } from '@anyswarm/core/adapters';
import type { ExecutionEnvironment, NativeInput } from '@anyswarm/core/sessions';
import { teamsTrial } from '../../../examples/swarm-program/expressiveness/reference/teams/program.js';
import { teamSessionProfile } from '../../../examples/swarm-program/expressiveness/reference/teams/profiles.js';

for (const approve of [true, false])
  test(`Program processes actual shutdown ${approve ? 'approval' : 'refusal'} after member settlement`, async () => {
    const names = new Map<string, string>();
    const idle = Promise.withResolvers<void>();
    const decision = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const stoppedLeases: string[] = [];
    const trial = teamsTrial({
      lead: 'leader',
      members: ['worker'],
      onMember: (name, agent) => names.set(agent.id, name),
      onStopped: () => stopped.resolve(),
    });
    const environment: ExecutionEnvironment = {
      provider: localProvider(),
      async execute(_lease, _command, io) {
        const input = JSON.parse(io.input) as NativeInput;
        const actor = names.get(input.self.id)!;
        await io.onLine(
          JSON.stringify({ type: 'session', backend: 'codex', sessionId: actor, resumed: turns.has(actor) }),
        );
        turns.add(actor);
        let serial = 0;
        const call = async (name: string, args: unknown) => {
          const line = await io.onLine(
            JSON.stringify({ type: 'call', id: String(++serial), name, arguments: args }),
          );
          const reply = JSON.parse(line!);
          assert.equal(reply.ok, true);
          assert.equal(reply.effect, 'unverified', 'Host preserves attached write semantics');
          return reply.value;
        };
        if (actor === 'leader' && !requested) {
          requested = true;
          await idle.promise;
          await call('team_shutdown_request', { target: 'worker', reason: 'Checkpoint' });
        } else if (actor === 'worker' && input.prompt.includes('shutdown_request')) {
          const result = await call('team_shutdown_response', {
            approve,
            reason: approve ? 'Safe' : 'Still working',
          });
          assert.equal(result.approved, approve);
          await io.onLine(JSON.stringify({ type: 'final', text: 'Actual member shutdown answer' }));
          decision.resolve();
          return 'settled';
        }
        await io.onLine(JSON.stringify({ type: 'final', text: actor + ' actual final' }));
        if (actor === 'worker') idle.resolve();
        return 'settled';
      },
      async stop(lease) {
        stoppedLeases.push(lease.resourceKey);
        return 'stopped';
      },
      async readFile() {
        throw Error('No file');
      },
    };
    const turns = new Set<string>();
    let requested = false;
    const profiles = Object.fromEntries(
      Object.entries(trial.roles).map(([role, spec]) => [
        role,
        teamSessionProfile(
          trial.workspace,
          {
            environment,
            tools: spec.tools,
            settings: {
              backend: 'codex',
              model: 'local-test',
              effort: 'medium',
              baseUrl: 'http://127.0.0.1:1',
              apiKey: 'local',
              workspace: 'tools-only',
            },
          },
          (agent) => names.get(agent.id)!,
        ),
      ]),
    );
    const handle = await createHost({ profiles, managed: trial.managed, attached: trial.attached }).start(
      trial.program,
      null,
      { ...trial.limits, turnMs: 2000, deadlineMs: 5000 },
      { requestId: 'start' },
    );
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        decision.promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('decision timeout')), 3000);
        }),
      ]);
      if (approve) await stopped.promise;
      assert.equal(trial.workspace.live.has('worker'), !approve);
      assert.equal(stoppedLeases.length, approve ? 1 : 0);
      const notices = trial.workspace.notices.filter((row) => row.message.kind === 'notification');
      assert.ok(notices.some((row) => JSON.parse(row.message.body).finalAnswer === 'worker actual final'));
      if (!approve)
        assert.equal((trial.workspace.call('worker', 'list').members as string[]).includes('worker'), true);
    } finally {
      clearTimeout(timer);
      await handle.stop({ requestId: 'cleanup' });
    }
    assert.equal((await handle.result()).resources, 'released');
  });

test('session failure notification carries actual native error evidence to Lead input', async () => {
  const names = new Map<string, string>();
  const turns = new Set<string>();
  const received = Promise.withResolvers<string>();
  const trial = teamsTrial({
    lead: 'leader',
    members: ['worker'],
    onMember: (name, agent) => names.set(agent.id, name),
  });
  const environment: ExecutionEnvironment = {
    provider: localProvider(),
    async execute(_lease, _command, io) {
      const input = JSON.parse(io.input) as NativeInput;
      const actor = names.get(input.self.id)!;
      await io.onLine(
        JSON.stringify({ type: 'session', backend: 'codex', sessionId: actor, resumed: turns.has(actor) }),
      );
      turns.add(actor);
      if (actor === 'worker') {
        await io.onLine(JSON.stringify({ type: 'event', name: 'native.failure', data: { code: 'UNAVAILABLE' } }));
        return 'failed';
      }
      if (input.prompt.includes('notification')) received.resolve(input.prompt);
      await io.onLine(JSON.stringify({ type: 'final', text: 'Lead observed available evidence' }));
      return 'settled';
    },
    async stop() {
      return 'stopped';
    },
    async readFile() {
      throw Error('No file');
    },
  };
  const profiles = Object.fromEntries(
    Object.entries(trial.roles).map(([role, spec]) => [
      role,
      teamSessionProfile(
        trial.workspace,
        {
          environment,
          tools: spec.tools,
          settings: {
            backend: 'codex',
            model: 'local-test',
            effort: 'medium',
            baseUrl: 'http://127.0.0.1:1',
            apiKey: 'local',
            workspace: 'tools-only',
          },
        },
        (agent) => names.get(agent.id)!,
      ),
    ]),
  );
  const handle = await createHost({ profiles, managed: trial.managed, attached: trial.attached }).start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 2000, deadlineMs: 5000 },
    { requestId: 'start' },
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    const input = await Promise.race([
      received.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('notification timeout')), 3000);
      }),
    ]);
    const notification = JSON.parse(JSON.parse(input).messages[0].body);
    assert.deepEqual(notification, { member: 'worker', status: 'failed', error: '{"code":"UNAVAILABLE"}' });
  } finally {
    clearTimeout(timer);
    await handle.stop({ requestId: 'cleanup' });
  }
  assert.equal((await handle.result()).resources, 'released');
});
