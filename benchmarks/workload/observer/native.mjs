// Fixed local protocol fixture. It has no provider client or network imports.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const receive = async () => { const row = await lines.next(); if (row.done) throw Error('Input closed'); return JSON.parse(row.value); };
const send = row => process.stdout.write(JSON.stringify(row) + '\n');
const start = await receive();
const { program, actor } = JSON.parse(start.prompt);
send({ type: 'session', backend: 'fixture', sessionId: 'thread-' + actor, resumed: false });
let n = 0;
async function call(name, args) {
  const id = 'c' + (++n);
  send({ type: 'call', id, name, arguments: args });
  const reply = await receive();
  assert.equal(reply.id, id); assert.equal(reply.ok, true);
  assert.notEqual(reply.value?.status, 'rejected');
  return reply.value;
}
if (program === 'T') {
  if (actor === 'lead') {
    for (const task of [{ id: 'source', depends: [] }, { id: 'check', depends: [] }, { id: 'report', depends: ['source', 'check'] }])
      await call('team_create', { task });
  } else if (actor === 'reader') {
    await call('team_list', {});
    await call('team_claim', { task: 'source' });
    await call('team_send', { target: 'writer', body: 'private-value=25' });
    await call('team_complete', { task: 'source', result: 'source prepared' });
  } else if (actor === 'helper') {
    await call('team_list', {});
    await call('team_claim', { task: 'check' });
    await call('team_complete', { task: 'check', result: 'independent prerequisite completed' });
  } else {
    const inbox = await call('team_checkpoint', { toolResult: { text: 'boundary' } });
    const message = inbox.messages.find(row => row.from === 'reader' && row.body === 'private-value=25');
    assert.ok(message);
    const value = Number(message.body.split('=')[1]);
    await call('team_list', {});
    await call('team_claim', { task: 'report' });
    await call('team_complete', { task: 'report', result: { value: value ** 2 } });
  }
} else if (program === 'S') {
  if (actor === 'red') {
    await call('resources_inspect_resource', { address: 'source' });
    await call('knowledge_publish_message', { subtask: 'year', artifact: '1998', rationale: 'source: source states year', references: ['source'] });
  } else {
    const search = await call('knowledge_search_datastore', { query: 'year' });
    assert.ok(search.messages.some(m => m.address === 'm0'));
    const visit = await call('knowledge_visit_messages', { addresses: ['m0'] });
    assert.equal(visit.messages[0].artifact, '1998');
    await call('knowledge_publish_message', { subtask: 'year verified', artifact: visit.messages[0].artifact, rationale: 'm0: reuse the independently read year', references: ['m0'] });
  }
} else throw Error('Unsupported controlled Program');
send({ type: 'final', text: 'controlled protocol complete' });
process.exitCode = 0;
process.stdin.destroy();
