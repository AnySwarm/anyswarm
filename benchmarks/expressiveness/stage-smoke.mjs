// Runs inside the independent installed consumer. No checkout imports or models.
import assert from 'node:assert/strict';
import { defineSwarm } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const req = requestId => ({ requestId });
const limits = { maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 1,
  maxSubscriptions: 0, maxRedeliveries: 0, deadlineMs: 5000, turnMs: 1000 };
let delivered;
const definition = {
  manifest: { deliverParcel: { topic: 'parcels', effect: 'write' } },
  run(tx, action) {
    assert.equal(action.op, 'deliverParcel');
    assert.deepEqual(action.input, { label: 'independent-consumer' });
    delivered = { author: action.subject, label: action.input.label };
    tx.put('latest', delivered);
    tx.append('parcels', delivered);
    return delivered;
  },
};
const program = defineSwarm({
  name: 'consumer-parcel-route',
  async setup(s) {
    const medium = await s.mount('parcel-counter', {
      adapter: 'consumer-parcels', ownership: 'owned', config: {},
    }, req('counter'));
    const member = await s.spawn({ name: 'courier', profile: 'delivery' }, req('courier'));
    await s.bind(member, medium, [{ topic: 'parcels', ops: ['deliverParcel'] }],
      { ...req('parcel-rights'), ifVersion: 0 });
    await s.finishOn({ medium, topic: 'parcels' }, req('delivered'));
    await s.activate(member, 'independent-consumer', req('parcel-input'));
  },
});
const host = createHost({ managed: { 'consumer-parcels': definition }, profiles: {
  delivery: { provider: localProvider(), executor: scriptExecutor(async port => {
    const binding = (await port.bindings()).find(b => b.name === 'parcel-counter');
    assert.ok(binding);
    const reply = await port.invoke(binding.medium, 'deliverParcel',
      { label: port.cause.value }, req('delivery'));
    assert.deepEqual(reply.value, { author: port.self.id, label: 'independent-consumer' });
  }) },
} });
const handle = await host.start(program, null, limits, req('consumer-run'));
const report = await handle.result();
assert.equal(report.outcome, 'completed');
assert.equal(report.execution, 'stopped');
assert.equal(report.resources, 'released');
assert.equal(report.usage.activations, 1);
assert.equal(openRecord(await handle.exportRecord()).verify().verdict, 'consistent');
assert.ok(delivered?.author);

let allocated = false;
const provider = localProvider();
provider.allocate = async () => { allocated = true; throw Error('Unexpected allocation'); };
const unsupported = createHost({ profiles: {
  delivery: { provider, executor: scriptExecutor(() => { throw Error('Unexpected dispatch'); }) },
} });
const rejected = await unsupported.start(defineSwarm({ name: 'consumer-unsupported', async setup(s) {
  await s.spawn({ name: 'isolated-courier', profile: 'delivery', requires: ['isolatedWrites'] }, req('unsupported'));
} }), null, limits, req('unsupported-run'));
const failure = await rejected.result();
assert.equal(failure.outcome, 'failed');
assert.deepEqual(failure.result, { reason: 'UNSUPPORTED' });
assert.equal(failure.resources, 'released');
assert.equal(allocated, false);
assert.equal(openRecord(await rejected.exportRecord()).verify().verdict, 'consistent');
console.log(JSON.stringify({ extension: 'passed', unsupportedCapability: 'passed', modelRequests: 0 }));
