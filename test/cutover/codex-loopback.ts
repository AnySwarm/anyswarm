// Explicit opt-in probe: real Codex CLI, dedicated temporary configuration,
// loopback-only Responses provider. No account, credentials or remote model.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexSessionExecutor } from '../../src/codex/index.js';
import { directoryProvider } from '../../src/process/index.js';
import { createHost } from '../../src/run/index.js';
import { openRecord } from '../../src/analysis/index.js';

const home = mkdtempSync(join(tmpdir(), 'codex-program-'));
const codexHome = join(home, '.codex');
const root = join(home, 'leases');
const requests: string[] = [];
const provider = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
  let body = '';
  req.setEncoding('utf8');
  for await (const part of req) body += part;
  requests.push(body);
  const item = {
    type: 'message', id: 'message_' + requests.length, role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'LOCAL_OUTPUT_' + requests.length, annotations: [] }],
  };
  const response = {
    id: 'resp_' + requests.length, object: 'response', created_at: 1, model: 'local-test', status: 'completed',
    output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: item.content[0].text },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
});
try {
  mkdirSync(codexHome, { mode: 0o700 });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const address = provider.address();
  assert.ok(address && typeof address !== 'string');
  writeFileSync(join(codexHome, 'config.toml'), [
    'project_doc_max_bytes=0', 'model="local-test"', 'model_provider="loopback"',
    '[model_providers.loopback]', 'name="Program loopback"',
    'base_url="http://127.0.0.1:' + address.port + '/v1"', 'wire_api="responses"',
    'request_max_retries=0', 'stream_max_retries=0',
  ].join('\n'), { mode: 0o600 });

  process.env.HOME = home;
  const executor = codexSessionExecutor({ root, codexHome, binary: process.env.CODEX_BIN, medium: 'work', topic: 'out' });
  const host = createHost({ profiles: { reader: { provider: directoryProvider({ root }), executor } } });
  const id = (requestId: string) => ({ requestId });
  const handle = await host.start({
    name: 'loopback',
    async setup(s) {
      const m = await s.mount('work', { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['out'] } }, id('m'));
      const a = await s.spawn({ name: 'reader', profile: 'reader' }, id('reader'));
      await s.bind(a, m, [{ topic: 'out', ops: ['append'] }], { ...id('rights'), ifVersion: 0 });
      await s.activate(a, 'FIRST_TURN', id('first'));
      await s.activate(a, 'SECOND_TURN', id('second'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      let completed = 0;
      for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (event.kind === 'activation.failed') throw Error('Codex turn failed');
        if (event.kind === 'activation.settled' && ++completed === 2) return c.finish(null, id('finish'));
      }
    },
  }, null, {
    maxMembers: 1, maxConcurrent: 1, maxQueue: 2, maxSubscriptions: 0, maxActivations: 2, maxRedeliveries: 0,
    turnMs: 30_000, deadlineMs: 75_000,
  }, id('loopback'));
  const report = await handle.result();
  const record = openRecord(await handle.exportRecord());
  const commits = [...record.history({ kind: 'medium.committed' })].length;
  const verified = record.verify().verdict;
  const resumed = requests[1]?.includes('LOCAL_OUTPUT_1') ?? false;
  console.log(JSON.stringify({ requests: requests.length, resumed, commits, verified,
    outcome: report.outcome, execution: report.execution, resources: report.resources }));
  assert.equal(report.outcome, 'completed');
  assert.equal(requests.length, 2);
  assert.ok(requests[0].includes('FIRST_TURN') && requests[1].includes('SECOND_TURN') && resumed);
  assert.equal(commits, 2);
  assert.equal(verified, 'consistent');
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');
} finally {
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { force: true, recursive: true });
}
