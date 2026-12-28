import type { Captured } from '../process.ts';
import { canonical, isObject } from '../model.ts';
type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) && value.every(isObject) ? value : []);
const object = (value: unknown): Row => (isObject(value) ? value : {});
const same = (a: unknown, b: unknown) => a !== undefined && b !== undefined && canonical(a) === canonical(b);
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
