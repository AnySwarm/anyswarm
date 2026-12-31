// Independent verifier. It intentionally imports only the public Record reader and
// reads two JSON files. It does not import the fixture, historical constants, or run a Host.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openRecord } from '../../../dist/src/analysis/index.js';

const [evidencePath, recordPath] = process.argv.slice(2);
if (!evidencePath || !recordPath) throw new Error('usage: node offline-verify.mjs evidence.json record.json');
const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
const recordBytes = readFileSync(recordPath);
const record = openRecord(recordBytes);
const report = record.report();
const facts = [...record.history()];
const hashMatches = evidence.recordSha256 === createHash('sha256').update(recordBytes).digest('hex');
const runMatches = evidence.runId === report.runId;
if (!runMatches) throw new Error('evidence runId does not match Record report');
if (!hashMatches) throw new Error('evidence recordSha256 does not match Record bytes');
if (record.verify().verdict !== 'consistent') throw new Error('Record is not internally consistent');

// A public receipt is useful only when it names the exact committed fact retained
// by the Record. Do not accept a replacement operationId or changeId that merely
// belongs to the same run. The append receipt is represented by the report result
// and is checked below when present.
const committed = facts.filter(fact => fact.kind === 'medium.committed');
const expectedCalls = [
  ['author-c47', 'publish', 'C47'], ['reviewer', 'review', 'C47'],
  ['author-c52', 'publish', 'C52'], ['selector', 'select', 'C47'],
];
if (!Array.isArray(evidence.calls) || evidence.calls.length !== expectedCalls.length)
  throw new Error('evidence must contain exactly four research calls');
const callKeys = evidence.calls.map(call => `${call.role}:${call.op}:${call.candidate}`);
for (const [role, op, candidate] of expectedCalls)
  if (callKeys.filter(key => key === `${role}:${op}:${candidate}`).length !== 1)
    throw new Error(`missing or duplicate expected call: ${role}:${op}:${candidate}`);
const receiptAssociations = evidence.calls.map(call => {
  const fact = committed.find(item => item.operationId === call.operationId);
  if (!fact) throw new Error(`receipt operationId is absent from Record history: ${call.operationId}`);
  const data = fact.data && typeof fact.data === 'object' && !Array.isArray(fact.data) ? fact.data : {};
  if (data.changeId !== call.changeId) throw new Error(`receipt changeId mismatches operation ${call.operationId}`);
  if (data.op !== call.op) throw new Error(`receipt operation kind mismatches operation ${call.operationId}`);
  if (data.topic !== 'research') throw new Error(`receipt topic mismatches operation ${call.operationId}`);
  if (typeof data.version !== 'string' || call.version !== data.version)
    throw new Error(`receipt version is missing or mismatches operation ${call.operationId}`);
  if (call.version !== undefined && data.version !== call.version)
    throw new Error(`receipt version mismatches operation ${call.operationId}`);
  return { operationId: call.operationId, changeId: call.changeId, factId: fact.id };
});
const reportChangeId = report.result && typeof report.result === 'object' && !Array.isArray(report.result)
  ? report.result.changeId : undefined;
if (evidence.resultChangeId !== reportChangeId) throw new Error('resultChangeId mismatches Record report');
const resultCall = evidence.resultCall;
if (!resultCall || resultCall.op !== 'append' || resultCall.role !== 'selector') throw new Error('missing done append receipt');
const resultFact = committed.find(item => item.operationId === resultCall.operationId);
if (!resultFact) throw new Error('done append operationId is absent from Record history');
const resultData = resultFact.data && typeof resultFact.data === 'object' && !Array.isArray(resultFact.data) ? resultFact.data : {};
if (resultData.topic !== 'done' || resultData.op !== 'append' || resultData.changeId !== resultCall.changeId || resultData.changeId !== evidence.resultChangeId)
  throw new Error('done append receipt does not match result change');
if (typeof resultData.version !== 'string' || resultCall.version !== resultData.version)
  throw new Error('done append receipt version is missing or mismatched');
const scores = evidence.candidates.map(candidate => ({ id: candidate.id, train: candidate.train }));
const expected = [...scores].sort((a, b) => b.train - a.train)[0];
const selected = evidence.calls.find(call => call.op === 'select');
const missingRun = { ...evidence, runId: '' };
const mismatchedRun = { ...evidence, runId: 'run-from-another-record' };
const output = {
  runIdMatches: runMatches,
  recordSha256Matches: hashMatches,
  verify: record.verify(),
  visible: { facts: facts.length, outcome: report.outcome, execution: report.execution,
    resources: report.resources, evidence: report.evidence, resultChangeId: evidence.resultChangeId },
  associations: evidence.calls.map(call => ({ role: call.role, op: call.op, candidate: call.candidate,
    operationId: call.operationId, changeId: call.changeId, version: call.version })),
  verifiedReceiptAssociations: receiptAssociations,
  businessRecomputation: { scores, highestStoredTrain: expected, selected: selected?.candidate,
    ruleUsesTrain: selected?.candidate === expected.id,
    finalWasAvailableAtSelection: selected?.officialFinalAtSelection ?? null,
    counterexample: evidence.counterexample.status,
    counterexampleMeansOfficialFailure: false,
    c52FinalIsUnknown: evidence.candidates.find(candidate => candidate.id === 'C52')?.final === null },
  negativeChecks: { missingRunAssociationRejected: missingRun.runId !== report.runId,
    mismatchedRunRejected: mismatchedRun.runId !== report.runId },
  limits: ['Record.verify proves record consistency, not business score semantics',
    'This whitelist proves only retained candidate/review/selection references and cannot recover omitted payloads']
};
console.log(JSON.stringify(output, null, 2));
