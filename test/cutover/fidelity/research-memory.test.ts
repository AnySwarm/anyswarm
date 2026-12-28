import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResearchWorkspace } from '../../../examples/swarm-program/expressiveness/reference/research/workspace.js';

test('lead recovers an external plan after context rotation and rejects malformed recipients before allocation', () => {
  const workspace = new ResearchWorkspace({
    question: 'Audit the opening date',
    documents: { 'a.txt': ['Opened in 1998.'] },
    lead: 'lead',
  });
  workspace.authorize('child', 'lead');
  const plan = [{ view: 'archive', source: 'a.txt' }];
  workspace.call('lead', 'plan', { views: plan });
  assert.deepEqual(workspace.call('lead', 'rotate', {}).retainedConversation, []);
  for (const child of [{ childId: 'child' }, JSON.stringify({ childId: 'child' }), 'unknown', 'lead']) {
    assert.equal(workspace.call('lead', 'assign', { child, document: 'a.txt' }).status, 'rejected');
    assert.deepEqual(workspace.allocations, {});
  }
  assert.deepEqual(workspace.call('lead', 'assign', { child: 'child', document: 'a.txt' }), {
    status: 'assigned',
    recipient: 'child',
    document: 'a.txt',
  });
  workspace.revoke('child');
  assert.equal(workspace.call('child', 'source', { source: 'a.txt' }).status, 'rejected');
});
