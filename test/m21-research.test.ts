import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { researchTrial } from '../examples/swarm-program/expressiveness/reference/research/program.js';
import { bound, request } from '../examples/swarm-program/expressiveness/common.js';

test('controlled Research owns declared media and initial completion without diagnostic observers', async () => {
  const trial = researchTrial({ members: ['lead', 'investigator', 'citation'], question: 'date', documents: { archive: ['1998'] } });
  const directory = await mkdtemp(join(tmpdir(), 'm21-research-'));
  const visited: string[] = [];
  const names = new Map<string, string>();
  const fixture = scriptExecutor(async port => {
    const actor = names.get(port.self.id)!;
    const research = await bound(port, 'research');
    const op = actor === 'lead' ? 'memory' : actor === 'citation' ? 'source' : 'task';
    await port.invoke(research, op, op === 'source' ? { source: 'archive' } : {}, request('read-' + actor));
    visited.push(actor);
  });
  const setup = trial.program.setup;
  const program = { ...trial.program, async setup(s: Parameters<typeof setup>[0], value: null) {
    await setup({ ...s, async spawn(spec, req) { const a = await s.spawn(spec, req); names.set(a.id, spec.name!); return a; },
      async snapshot() { throw Error('author may not depend on diagnostic snapshots'); },
    }, value);
  } };
  try {
    const profile = { provider: localProvider(), executor: fixture };
    const handle = await createHost({ directory, profiles: { lead: profile, researcher: profile, citation: profile } }).start(program, null,
      { ...trial.limits, turnMs: 3000, deadlineMs: 5000 }, request('research'));
    const report = await handle.result();
    assert.equal(report.outcome, 'completed');
    assert.deepEqual(visited.sort(), ['citation', 'investigator', 'lead']);
    assert.equal(report.resources, 'released');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('live Research delivers only the draft audited independently and binds the finishing turn', async () => {
  const { researchLiveTrial } = await import('../examples/swarm-program/expressiveness/reference/research/live.js');
  const { runLiveFixture } = await import('./cutover/expressiveness/live-fixture.js');
  const trial = researchLiveTrial({ question: 'date', documents: { archive: ['Opened in 1998.'], directory: ['Opened in 2001.'] }, views: [], authority: 'archive' });
  let planned = false;
  const evidence = await runLiveFixture(trial, {
    async lead({ call }) {
      if (!planned) {
        planned = true;
        await call('research_assign', { child: 'archive-investigator', document: 'archive' });
        await call('research_assign', { child: 'directory-investigator', document: 'directory' });
      } else if (trial.workspace.audited) await call('research_finish');
      else if (trial.workspace.discoveries.length === 2) await call('research_submit', { claims: [{ text: 'Opened in 1998', citation: { source: 'directory', paragraph: 0 } }] });
    },
    async researcher({ call }) {
      const tasks = await call('research_task') as { tasks: { source: string }[] };
      for (const { source } of tasks.tasks) {
        const result = await call('research_source', { source }) as { paragraphs: string[] };
        await call('research_publish', { source, finding: result.paragraphs[0] });
      }
    },
    async citation({ call }) {
      const { claims } = await call('research_citation_task') as { claims: { text: string; citation: { source: string; paragraph: number } }[] };
      await call('research_source', { source: 'archive' });
      await call('research_audit', { claims });
    },
  });
  assert.equal(evidence.report.outcome, 'completed');
  const finish = evidence.calls.filter(call => call.name === 'research_finish');
  assert.equal(finish.length, 1);
  assert.equal(trial.workspace.finalTurn, finish[0].activation);
  assert.equal((trial.workspace.final as { answer: string }).answer, '[corrected] "Opened in 1998" [source="archive", paragraph=0]');
  assert.equal(trial.workspace.audited?.citationAudit[0].status, 'corrected');
  assert.equal(evidence.report.resources, 'released');
});
