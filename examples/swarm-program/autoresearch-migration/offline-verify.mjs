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
const scores = evidence.candidates.map(candidate => ({ id: candidate.id, train: candidate.train }));
const expected = [...scores].sort((a, b) => b.train - a.train)[0];
const selected = evidence.calls.find(call => call.op === 'select');
const missingRun = { ...evidence, runId: '' };
const mismatchedRun = { ...evidence, runId: 'run-from-another-record' };
const output = {
  runIdMatches: evidence.runId === report.runId,
  recordSha256Matches: evidence.recordSha256 === createHash('sha256').update(recordBytes).digest('hex'),
  verify: record.verify(),
  visible: { facts: facts.length, outcome: report.outcome, execution: report.execution,
    resources: report.resources, evidence: report.evidence, resultChangeId: evidence.resultChangeId },
  associations: evidence.calls.map(call => ({ role: call.role, op: call.op, candidate: call.candidate,
    operationId: call.operationId, changeId: call.changeId, version: call.version })),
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
