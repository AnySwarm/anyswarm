import assert from 'node:assert/strict';
import { test } from 'node:test';
import { teamsLiveTrial } from '../../../examples/swarm-program/expressiveness/reference/teams/live.js';
import { reportSource } from '../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';
import { runLiveFixture } from '../expressiveness/live-fixture.js';

test('live Teams integrates private peer material and Lead receives the independently built report', async () => {
  const material = [{ field: 'private_field', expected: 'released' }];
  const trial = teamsLiveTrial({ material });
  let created = false;
  const retained = new Map<string, { body: string }[]>();
  const evidence = await runLiveFixture(trial, {
    async lead({ call }) {
      if (!created) {
        created = true;
        for (const task of [
          { id: 'execution', depends: [] },
          { id: 'resources', depends: [] },
          { id: 'summary', depends: ['execution', 'resources'] },
        ])
          await call('team_create', { task });
        for (const [task, actor] of [
          ['execution', 'execution-reader'],
          ['resources', 'resource-reader'],
          ['summary', 'report-writer'],
        ])
          await call('team_assign', { task, actor });
        return;
      }
      const state = (await call('team_list')) as { tasks: { id: string; status: string }[] };
      if (state.tasks.find((task) => task.id === 'summary')?.status === 'completed')
        await call('team_deliver', { summary: 'Report checked and delivered.' });
    },
    async member({ input, call }) {
      const prompt = JSON.parse(input.prompt) as { actor: string; messages?: { body: string }[] };
      retained.set(prompt.actor, [...(retained.get(prompt.actor) ?? []), ...(prompt.messages ?? [])]);
      const task =
        prompt.actor === 'execution-reader'
          ? 'execution'
          : prompt.actor === 'resource-reader'
            ? 'resources'
            : 'summary';
      const claim = (await call('team_claim', { task })) as { status: string };
      if (claim.status !== 'claimed') return;
      const brief = (await call('team_brief', { task })) as { material?: typeof material };
      if (task === 'resources') {
        await call('team_send', { target: 'report-writer', body: JSON.stringify(brief.material) });
        await call('team_complete', {
          task,
          result: {
            source: 'export const validate=(value,rules)=>rules.every(rule=>value[rule.field]===rule.expected);',
            notes: 'Generic validator.',
          },
        });
      } else if (task === 'execution')
        await call('team_complete', {
          task,
          result: { source: 'export const parse=JSON.parse;', notes: 'Parser checked.' },
        });
      else {
        const messages = retained.get(prompt.actor) ?? [];
        assert.ok(messages.length, 'Private material reaches the real recipient input');
        const received = JSON.parse(messages.at(-1)!.body);
        const source = reportSource(received);
        await call('team_complete', {
          task,
          result: { source, notes: 'complete/pending/missing tests in the member harness' },
        });
        await call('team_send', { target: 'lead', body: 'The report source is completed and tested.' });
      }
    },
  });
  assert.equal(evidence.report.outcome, 'completed');
  assert.equal(evidence.report.resources, 'released');
  assert.equal(trial.workspace.mailboxes.get('report-writer')?.[0].from, 'resource-reader');
  assert.ok(
    (trial.workspace.tasks.find((task) => task.id === 'summary')?.result as { source: string }).source.includes(
      'private_field',
    ),
  );
});
