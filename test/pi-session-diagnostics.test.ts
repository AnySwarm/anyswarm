import test from 'node:test';
import assert from 'node:assert/strict';
import { createPiSessionStderrReader, PI_SESSION_OUTPUT_LIMIT } from '../scripts/pi-session-diagnostics.js';

const diagnostic = { code: 'PI_SESSION_OUTPUT_OVERFLOW', limitBytes: PI_SESSION_OUTPUT_LIMIT,
  queuedBytes: PI_SESSION_OUTPUT_LIMIT - 10, recordBytes: 100 };

test('Pi overflow stderr is reconstructed across chunks and reported at most once without payloads', () => {
  const records: unknown[] = [];
  const read = createPiSessionStderrReader(record => records.push(record));
  for (const byte of Buffer.from(JSON.stringify(diagnostic) + '\n')) read(Buffer.from([byte]));
  read(Buffer.from(JSON.stringify(diagnostic) + '\nPRIVATE_TRAILING_OUTPUT\n'));
  assert.deepEqual(records, [{ type: 'worker_error',
    message: `PI_SESSION_OUTPUT_OVERFLOW: stdout exceeds ${PI_SESSION_OUTPUT_LIMIT} bytes (queued=${diagnostic.queuedBytes}, record=100)` }]);
});

test('Pi stderr never promotes arbitrary text, extra payload fields or invalid bounds to Worker errors', () => {
  const records: unknown[] = [];
  const read = createPiSessionStderrReader(record => records.push(record));
  const invalid = [null, [], 'PRIVATE_TEXT', {}, { ...diagnostic, code: 'PRIVATE_TEXT' },
    { ...diagnostic, message: 'PRIVATE_TEXT' }, { ...diagnostic, limitBytes: 16 * 1024 * 1024 },
    ...[-1, 0.5, '1', NaN, Infinity, PI_SESSION_OUTPUT_LIMIT + 1].map(queuedBytes => ({ ...diagnostic, queuedBytes })),
    ...[-1, 0, 0.5, '100', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(recordBytes => ({ ...diagnostic, recordBytes })),
    { ...diagnostic, queuedBytes: 0, recordBytes: PI_SESSION_OUTPUT_LIMIT }];
  read(Buffer.from('PRIVATE_TEXT\n'));
  for (const value of invalid) read(Buffer.from(JSON.stringify(value) + '\n'));
  assert.deepEqual(records, []);
  read(Buffer.from(JSON.stringify(diagnostic) + '\n'));
  assert.equal(records.length, 1);
  assert.equal(JSON.stringify(records).includes('PRIVATE_TEXT'), false);
});

test('oversized stderr lines are discarded through newline before accepting another bounded diagnostic', () => {
  const records: unknown[] = [];
  const read = createPiSessionStderrReader(record => records.push(record));
  read(Buffer.from('PRIVATE_TEXT'.repeat(1024)));
  read(Buffer.from(JSON.stringify(diagnostic) + '\n'));
  assert.deepEqual(records, []);
  read(Buffer.from(JSON.stringify(diagnostic)));
  assert.deepEqual(records, [], 'An unterminated stderr fragment is not a diagnostic');
  read(Buffer.from('\n'));
  assert.equal(records.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(records)) < 256);
});
