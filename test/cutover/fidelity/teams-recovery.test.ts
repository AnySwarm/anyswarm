import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createHost, defineSwarm, type Controller } from '@anyswarm/core';
import type { Json } from '@anyswarm/core/build';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { teamsTrial } from '../../../examples/swarm-program/expressiveness/reference/teams/program.js';
import { teamsLiveTrial } from '../../../examples/swarm-program/expressiveness/reference/teams/live.js';
import { TeamWorkspace } from '../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';

for (const create of [teamsTrial, teamsLiveTrial]) {
  for (const stage of ['refused', 'retry', 'queued', 'emitted', 'gap'] as const) {
    test(create.name + ' persists exact message progress through ' + stage, async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'team-cursor-'));
      t.after(() => rm(directory, { recursive: true, force: true }));
      const options = { lead: 'lead', members: ['parser', 'reader', 'writer'], directory, material: [] };
      const trial = create(options);
      const marker = randomUUID();
      const received: string[] = [];
      const has = (v: Json) => JSON.stringify(v).includes(marker);
      const reopen = () => new TeamWorkspace(options);
      assert.equal(trial.workspace.call('reader', 'send', { target: 'writer', body: marker }).status, 'sent');
      const executor = scriptExecutor(async (port, signal) => {
        if (port.cause.kind === 'change' || !has(port.cause.value)) return;
        received.push((port.cause.value as { actor: string }).actor);
        if (stage === 'emitted')
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
      });
      if (stage === 'queued') {
        // Hold this admitted turn before emitting any bytes to the client.
        const { dispatch, status, interrupt } = executor;
        let held: string | undefined;
        executor.dispatch = async (...args) => {
          const [activation, , cause] = args;
          if (cause.kind !== 'change' && has(cause.value)) {
            held = activation.id;
            return 'accepted';
          }
          return dispatch(...args);
        };
        executor.status = async (activation) => (activation.id === held ? 'busy' : status(activation));
        executor.interrupt = async (activation, req) =>
          activation.id === held ? 'stopped' : interrupt(activation, req);
      }
      let calls = 0,
        gaps = 0;
      const program = defineSwarm<null>({
        ...trial.program,
        async controller(c) {
          const controls: Controller = {
            ...c,
            async activate(agent, input, req) {
              if (!has(input)) return c.activate(agent, input, req);
              calls++;
              if (stage === 'refused' || (stage === 'retry' && calls === 1))
                throw Object.assign(Error('FULL'), { code: 'FULL' });
              const turn = await c.activate(agent, input, req);
              if (stage === 'queued') await c.stop(turn, { requestId: 'cancel-queued' });
              return turn;
            },
          };
          await trial.program.controller!(controls, null);
        },
      });
      const profile = { executor, provider: localProvider() };
      const handle = await createHost({
        profiles: { lead: profile, member: profile },
        attached: trial.attached,
      }).start(
        program,
        null,
        { ...trial.limits, turnMs: stage === 'emitted' ? 100 : 1000, deadlineMs: 3000 },
        { requestId: 'start' },
      );
      if (stage === 'gap') {
        // Observation is diagnostic only. A genuine public cursor error must not
        // alter mailbox control, which no longer consumes the watch stream.
        const observer = handle
          .watch(handle.run, { after: 'invalid-cursor' as never })
          [Symbol.asyncIterator]();
        await assert.rejects(observer.next(), { code: 'GAP' });
        gaps++;
      }
      if (stage === 'retry' || stage === 'gap') {
        for (let attempt = 0; attempt < 1000; attempt++) {
          if (received.length && !trial.workspace.hasUnread('writer')) break;
          await new Promise((resolve) => setImmediate(resolve));
        }
        assert.deepEqual(received, ['writer']);
        assert.equal(trial.workspace.hasUnread('writer'), false);
        if (stage === 'gap') assert.equal(gaps, 1);
        // This protocol fixture has no business completion/deliver instruction.
        // The operator stops it after the independent receipt witness passes.
        await handle.stop({ requestId: 'witnessed-delivery-stop' });
      }
      const report = await handle.result();
      assert.equal(report.resources, 'released');
      const reopened = reopen();
      if (stage === 'refused') {
        assert.ok(calls > 0);
        assert.equal(reopened.hasUnread('writer'), true);
        assert.equal(reopened.drain('writer')[0].body, marker);
      } else if (stage === 'retry' || stage === 'gap') {
        assert.equal(report.outcome, 'cancelled');
        assert.deepEqual(received, ['writer']);
        assert.equal(reopened.hasUnread('writer'), false);
        assert.equal(reopened.pending.size, 0);
      } else {
        assert.equal(report.outcome, 'failed');
        assert.deepEqual(received, stage === 'queued' ? [] : ['writer']);
        assert.equal(reopened.hasUnread('writer'), true);
        assert.equal(reopened.pending.get('writer')?.status, 'unknown');
        assert.deepEqual(reopened.drain('writer'), []);
      }
    });
  }
}
