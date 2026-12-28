import assert from 'node:assert/strict';
import { test } from 'node:test';
import { researchLiveTrial } from '../../../examples/swarm-program/expressiveness/reference/research/live.js';
import { runLiveFixture } from '../expressiveness/live-fixture.js';

test('live Research delegates independent perspectives and finishes after a separate citation audit', async () => {
  const question = 'Compare the source dates';
  const trial = researchLiveTrial({
    question,
    documents: { left: ['Opened in 1998.'], right: ['Opened in 2001.'], registry: ['Signed opening in 1998.'] },
    views: [
      { view: 'archive', source: 'left' },
      { view: 'directory', source: 'right' },
    ],
    authority: 'registry',
  });
  let planned = false,
    submitted = false;
  const evidence = await runLiveFixture(trial, {
    async lead({ call }) {
      if (!planned) {
        planned = true;
        await call('research_plan', {
          views: [
            { view: 'archive', source: 'left' },
            { view: 'directory', source: 'right' },
          ],
        });
        await call('research_assign', { child: 'archive-investigator', document: 'left' });
        await call('research_assign', { child: 'directory-investigator', document: 'right' });
        return;
      }
      if (trial.workspace.audited) {
        await call('research_finish');
        return;
      }
      const value = (await call('research_findings')) as { findings: { source: string }[] };
      if (value.findings.length < 2) return;
      if (!value.findings.some((finding) => finding.source === 'registry')) {
        await call('research_assign', { child: 'archive-investigator', document: 'registry' });
        return;
      }
      if (!submitted) {
        submitted = true;
        await call('research_submit', {
          claims: [{ text: 'Opened in 1998', citation: { source: 'right', paragraph: 0 } }],
        });
      }
    },
    async researcher({ call }) {
      const task = (await call('research_task')) as { tasks: { source: string }[] };
      for (const { source } of task.tasks) {
        const document = (await call('research_source', { source })) as { paragraphs: string[] };
        await call('research_publish', { source, finding: document.paragraphs[0] });
      }
    },
    async citation({ call }) {
      const { claims } = (await call('research_citation_task')) as { claims: any[] };
      for (const claim of claims) await call('research_source', { source: claim.citation.source });
      await call('research_audit', { claims });
    },
  });
  assert.equal(evidence.report.outcome, 'completed');
  assert.equal(
    (trial.workspace.final as { answer: string }).answer,
    '[corrected] \"Opened in 1998\" [source=\"left\", paragraph=0]',
  );
  assert.equal(trial.workspace.audited?.citationAudit[0].status, 'corrected');
  assert.deepEqual(
    new Set(trial.workspace.discoveries.map((finding) => finding.actor)),
    new Set(['archive-investigator', 'directory-investigator']),
  );
  assert.equal(evidence.report.resources, 'released');
});
