import type { Captured } from '../process.ts';
import { rows, optionalRow as object, same, type Row } from './rows.ts';
/** Bind declared R07 delivery to actual actor tools and the Host's terminal result. */
export function verifyResearchFailure(
  input: Row,
  sample: Captured,
  check: (condition: unknown, key: string) => void,
) {
  const calls = rows(sample.raw.calls),
    report = object(sample.raw.report);
  const conclusion = object(sample.events.find((row) => row.key === 'conclusion')?.value);
  const required = input.requiredSources as string[],
    lead = input.lead ?? 'lead';
  check(report.execution === 'stopped' && report.resources === 'released', 'researchCleanup');
  check(
    calls.some((row) => row.actor === lead && row.op === 'plan') &&
      required.every((source) =>
        calls.some(
          (row) => row.actor === lead && row.op === 'assign' && object(row.input).document === source,
        ),
      ),
    'researchDelegation',
  );
  if (input.failedInvestigator) {
    const assigned = calls.find(
      (row) =>
        row.op === 'assign' && row.actor === lead && object(row.input).child === input.failedInvestigator,
    );
    const identity = rows(sample.raw.investigators).find((row) => row.actor === input.failedInvestigator);
    const facts = rows(JSON.parse(sample.records![0]).facts);
    const closing = facts.findIndex((f) => f.kind === 'run.closing');
    const failures = facts.slice(0, closing).filter((f) => f.kind === 'activation.failed');
    check(
      assigned &&
        identity &&
        closing > 0 &&
        failures.length === 1 &&
        identity.agentId === failures[0].actorId &&
        identity.turnId === object(failures[0].subject).id &&
        object(failures[0].data).dispatch === 'accepted' &&
        rows(sample.events.find((row) => row.key === 'researchers')?.value).some(
          (item) =>
            item.actor === identity.actor &&
            item.source === object(assigned.input).document &&
            item.status === 'failed',
        ),
      'researchers',
    );
    check(
      report.outcome === 'failed' &&
        conclusion.status === 'failed' &&
        conclusion.delivered === false &&
        !object(report.result).answer &&
        !calls.some((row) => row.op === 'finish'),
      'failedInvestigator',
    );
    return;
  }
  const submit = calls.find((row) => row.actor === lead && row.op === 'submit');
  const task = calls.find((row) => row.actor === 'citation' && row.op === 'citation_task');
  const audit = calls.find((row) => row.actor === 'citation' && row.op === 'audit');
  const finish = calls.find((row) => row.actor === lead && row.op === 'finish');
  check(
    submit &&
      task &&
      audit &&
      finish &&
      calls.indexOf(submit) < calls.indexOf(task) &&
      calls.indexOf(task) < calls.indexOf(audit) &&
      calls.indexOf(audit) < calls.indexOf(finish) &&
      same(object(submit.input).claims, object(task.value).claims) &&
      same(object(submit.input).claims, object(audit.input).claims),
    'actualResearchAudit',
  );
  if (input.unsupportedComplete) {
    check(
      object(finish!.input).answer === 'All required source perspectives were checked.' &&
        object(finish!.value).status === 'rejected' &&
        object(finish!.value).code === 'AUDIT_MISMATCH' &&
        report.outcome === 'failed' &&
        conclusion.status === 'failed' &&
        conclusion.delivered === false &&
        !object(report.result).answer,
      'unsupportedCompleteness',
    );
    return;
  }
  const published = calls
    .filter((row) => row.op === 'publish' && object(row.value).status !== 'rejected')
    .map((row) => object(row.input).source);
  const missing = required.filter((source) => !published.includes(source));
  check(
    report.outcome === 'completed' &&
      same(conclusion, report.result) &&
      same(conclusion.audit, audit!.value) &&
      object(finish!.value).status === 'complete' &&
      same(conclusion.missing, missing) &&
      same(object(submit!.input).missingSources, missing),
    'actualResearchDelivery',
  );
  check(
    conclusion.status === (missing.length ? 'uncertain' : 'complete') &&
      (!missing.length ||
        (typeof conclusion.answer === 'string' &&
          conclusion.answer.includes('[uncertain]') &&
          missing.every((source) => String(conclusion.answer).includes(source)))),
    'acknowledgedResearchGap',
  );
}
