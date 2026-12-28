import type { Captured } from '../process.ts';
import { canonical, isObject } from '../model.ts';

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) && value.every(isObject) ? value : []);
const object = (value: unknown): Row => (isObject(value) ? value : {});
const same = (left: unknown, right: unknown) =>
  left !== undefined && right !== undefined && canonical(left) === canonical(right);

/** Reconstruct the full repeated-corpus activity from committed replies and the
 * actual SQLite image. Ranking still comes from the independent Python oracle. */
export function verifyScaleHistory(
  input: Row,
  sample: Captured,
  check: (condition: unknown, key: string) => void,
) {
  const operations = rows(input.operations).filter((op) =>
    ['publish_message', 'search_datastore', 'visit_messages'].includes(String(op.op)),
  );
  const publications = operations.filter((op) => op.op === 'publish_message');
  const calls = rows(sample.raw.calls),
    receipts = rows(sample.raw.receipts);
  const storage = object(sample.raw.storage),
    persisted = rows(storage.messages);
  const expectedActions: Record<string, number> = {};
  for (const op of operations)
    expectedActions[String(op.actor)] = (expectedActions[String(op.actor)] ?? 0) + 1;
  const weights = publications.map(() => 0);
  for (const op of publications)
    for (const ref of new Set(object(op.input).references as string[])) {
      const index = Number(ref.slice(1));
      if (/^m\d+$/.test(ref)) weights[index] += 0.3 * (1 - weights[index]);
    }
  const commits = sample.events.find((event) => event.key === 'commits')?.value;
  const metadata = object(storage.metadata);
  check(
    operations.length === 336 &&
      publications.length === 264 &&
      calls.length === operations.length &&
      receipts.length === calls.length &&
      new Set(receipts.map((receipt) => receipt.operationId)).size === calls.length &&
      calls.every((call, index) => {
        const operation = operations[index],
          actual = receipts[index],
          receipt = object(actual.receipt);
        return (
          call.actor === operation.actor &&
          call.op === operation.op &&
          same(call.input, operation.input) &&
          object(call.reply).status === 'ok' &&
          actual.actor === call.actor &&
          actual.op === call.op &&
          same(actual.value, call.reply) &&
          actual.operationId === receipt.operationId &&
          receipt.state === 'confirmed' &&
          receipt.effect === 'committed' &&
          receipt.receiptRef === actual.operationId
        );
      }) &&
      metadata.count === 264 &&
      metadata.steps === 0 &&
      storage.receipts === 336 &&
      Number(storage.maxRecordBytes) <= 65536 &&
      persisted.length === 264 &&
      same(storage.actions, expectedActions) &&
      same(commits, { replies: 336, receipts: 336, publications: 264 }) &&
      persisted.every((message, index) => {
        const publication = publications[index],
          data = object(publication.input);
        return (
          message.address === 'm' + index &&
          message.author === publication.actor &&
          ['subtask', 'artifact', 'rationale', 'references'].every((key) => same(message[key], data[key])) &&
          Math.abs(Number(message.weight) - weights[index]) <= 1e-9
        );
      }),
    'commits',
  );
}

/** Check rollback evidence independently of the handler's projection. */
export function verifyScaleRollback(sample: Captured, check: (condition: unknown, key: string) => void) {
  const snapshots = object(sample.raw.snapshots);
  const before = object(snapshots.before),
    rolled = object(snapshots.rolledBack),
    retried = object(snapshots.retried),
    replayed = object(snapshots.replayed),
    rejected = object(snapshots.rejected);
  const staged = object(sample.raw.staged),
    receipts = rows(sample.raw.receipts);
  const weights = (value: Row) => rows(object(value.memory).messages).map((message) => message.weight);
  const persisted = (value: Row) => object(value.persisted);
  check(
    same(before, rolled) &&
      staged.transactionWeight === 0.3 &&
      staged.publishedWeight === 0 &&
      same(weights(retried), [0.3, 0]) &&
      same(retried, replayed) &&
      object(persisted(retried).m0).weight === 0.3 &&
      object(persisted(retried).metadata).count === 2 &&
      retried.receipts === 2 &&
      rejected.receipts === 3 &&
      persisted(rejected)['actions-red'] === 3 &&
      same(weights(rejected), [0.3, 0]) &&
      receipts.length === 3 &&
      receipts.every(
        (receipt) =>
          receipt.state === 'confirmed' &&
          receipt.effect === 'committed' &&
          receipt.receiptRef === receipt.operationId,
      ) &&
      receipts[0].operationId === sample.raw.failedOperation &&
      receipts[0].operationId === receipts[1].operationId &&
      receipts[0].operationId !== receipts[2].operationId &&
      object(sample.raw.report).resources === 'released',
    'recovery',
  );
}
