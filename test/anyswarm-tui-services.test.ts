import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderServiceState } from '../scripts/anyswarm-tui-services.js';

test('Service presentation follows JSON Pointer and prints untrusted content as text', () => {
  const lines = renderServiceState({ count: 2, 'a/b': [{ name: '\x1b[2Junsafe\x07', value: 3 }], html: '<script>throw new Error()</script>' }, {
    summary: [{ label: 'Count', path: '/count' }, { label: 'Content', path: '/html' }],
    tables: [{ title: 'Items', path: '/a~1b', columns: [{ label: 'Name', path: '/name' }, { label: 'Value', path: '/value' }] }],
  });
  assert.deepEqual(lines, ['Count  2', 'Content  <script>throw new Error()</script>', 'Items', 'Name | Value', 'unsafe | 3']);
  assert.equal(renderServiceState({ answer: 42 })[0], '{"answer":42}');
});
