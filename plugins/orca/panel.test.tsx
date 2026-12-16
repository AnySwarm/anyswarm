import { assert, mockHost, mount, test } from 'orca/testing';
import * as panel from './panel';

test('strategy selection stays local and refresh requests workspace agents', async () => {
  const host = mockHost({ results: { 'agents.list': { agents: [{ agent: 'codex', title: 'Review patch', state: 'working', terminalId: null, stateStartedAt: 1 }] } } });
  const view = await mount(panel, { host });
  await view.press({ text: 'Review' });
  assert.equal(view.find({ role: 'status' })?.text, 'Review');
  await view.press({ text: 'Refresh' });
  assert.ok(view.find({ text: 'Review patch · working' }));
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
  await view.unmount();
});
