import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, appendFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { preparePackageArchive } from './fixtures/notes-installed-package.js';

const exec = promisify(execFile);

test('static export redacts structured previews and keeps byte offsets and preview limits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-trace-file-pages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = join(root, 'writer', 'artifacts');
  await mkdir(join(artifacts, 'files'), { recursive: true });
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ runtimeId: 'run', agents: [{ agentId: 'writer' }] }));
  await writeFile(join(root, 'harness-report.json'), JSON.stringify({
    outcome: 'completed', result: { password: 'test-password-placeholder', nested: { access_token: 'test-token-placeholder' } },
  }));
  await writeFile(join(root, 'evidence.jsonl'), JSON.stringify({
    type: 'input', agentId: 'writer', state: 'accepted', at: '2026-01-01T00:00:00Z', seq: 1,
    password: 'test-truncated-record-placeholder', payload: 'x '.repeat(550_000),
  }) + '\n');
  const text = 'a'.repeat(65_535) + '界🌊'.repeat(40_000);
  const files = [
    ['report.md', text],
    ['large.json', JSON.stringify({ lines: 'x'.repeat(270_000), api_key: 'test-long-placeholder' })],
  ];
  const manifest = [];
  for (const [path, contents] of files) {
    const bytes = Buffer.byteLength(contents);
    const sha256 = createHash('sha256').update(contents).digest('hex');
    await writeFile(join(artifacts, 'files', path), contents);
    manifest.push({ path, bytes, sha256, mode: 0o600 });
  }
  await writeFile(join(artifacts, 'manifest.json'), JSON.stringify({ files: manifest }));
  const { createTraceReader } = await import('../src/trace-viewer/reader.mjs');
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const path = 'writer/artifacts/files/report.md';
  const first = await reader.file(id, path, { limit: 65_536 });
  assert.equal(first.nextOffset, 65_535);
  const second = await reader.file(id, path, { identity: first.identity, offset: first.nextOffset, limit: 1 });
  assert.equal(second.text, '界');
  assert.equal(second.nextOffset, 65_538);
  const { exportDemoData } = await import(new URL('../../website/scripts/build-trace-demo.mjs', import.meta.url).href);
  const original = await exportDemoData({ root, sanitize: false });
  const data = await exportDemoData({ root, sanitize: true });
  assert.match(original.files[id]['harness-report.json'].text, /test-password-placeholder/);
  assert.match(data.files[id]['harness-report.json'].text, /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(data), /test-(?:password|token|long|truncated-record)-placeholder/);
  const largeRecord = Object.values(original.records[id]).find((detail: any) => detail.truncated) as any;
  assert.match(largeRecord.record, /test-truncated-record-placeholder/);
  assert.equal(data.records[id][largeRecord.event.id].truncated, true);
  assert.equal(data.records[id][largeRecord.event.id].record, undefined);
  assert.equal(data.files[id]['writer/artifacts/files/large.json'], undefined);

  const shim = await readFile(new URL('../../website/public/trace-demo/demo-shim.js', import.meta.url), 'utf8');
  const context: any = { URL, URLSearchParams, Response, TextEncoder, TextDecoder, setTimeout,
    location: new URL('http://demo.test/'), addEventListener() {}, fetch: async () => Response.json(data) };
  context.window = context;
  runInNewContext(shim, context);
  const request = async (offset: number, limit: number) =>
    (await context.fetch('/api/runs/' + encodeURIComponent(id) + '/files?' +
      new URLSearchParams({ path, identity: first.identity, offset: String(offset), limit: String(limit) }))).json();
  assert.equal((await request(0, 65_536)).nextOffset, first.nextOffset);
  assert.equal((await request(first.nextOffset, 1)).text, '界');
  const tail = await request(0, 256 * 1024);
  assert.equal(tail.truncated, false);
  assert.equal(tail.previewLimited, true);
  assert.ok(tail.nextOffset < tail.total);
  assert.equal(tail.text, text.slice(0, tail.text.length));
});

test('the static website demo preserves full-Run query and timeline focus navigation', async () => {
  const directory = new URL('../../website/public/trace-demo/', import.meta.url);
  const data = JSON.parse(await readFile(new URL('demo-data.json', directory), 'utf8'));
  const source = await readFile(new URL('demo-shim.js', directory), 'utf8');
  const context = {
    URL, URLSearchParams, Response, setTimeout,
    location: new URL('http://demo.test/trace-demo/index.html'),
    addEventListener() {},
    fetch: async () => new Response(JSON.stringify(data)),
    EventSource: class {},
  };
  context.window = context;
  runInNewContext(source, context);
  const { createTraceReader } = await import('../src/trace-viewer/reader.mjs');
  const reader = await createTraceReader({ root: fileURLToPath(new URL('../../test/fixtures/trace-viewer/runs/', import.meta.url)) });
  const [{ id }] = data.runs;
  const base = '/api/runs/' + encodeURIComponent(id);
  const page = await (await context.fetch(base + '/events?query=bash&type=tool&limit=25')).json();
  const expected = await reader.events(id, { query: 'bash', type: 'tool', limit: 25 });
  assert.ok(page.events.length > 0);
  assert.equal(page.total, expected.total);
  assert.equal(page.runTotal, expected.runTotal);
  assert.deepEqual(page.events.map((event) => event.id), expected.events.map((event) => event.id));
  const focused = await (await context.fetch(base + '/timeline?' + new URLSearchParams({ focus: page.events[0].id }))).json();
  const original = await reader.timeline(id, { focus: page.events[0].id });
  assert.deepEqual(focused.focus, original.focus);
  assert.deepEqual(focused.spans.map((span) => span.id), original.spans.map((span) => span.id));
  assert.equal((await context.fetch(base + '/events?query=' + 'x'.repeat(257))).status, 400);
});

test('static demo export preserves the complete boundary window and rejects larger Runs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-trace-demo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = join(root, 'bounded');
  await mkdir(run);
  await writeFile(join(run, 'runtime.json'), JSON.stringify({ runtimeId: 'bounded', agents: [{ agentId: 'a' }] }));
  const at = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
  const input = (index: number) => ({ type: 'input', agentId: 'a', state: 'accepted', at: at(index), seq: index + 1 });
  const rows = [
    { type: 'native', agentId: 'a', seq: 1, at: at(0), eventType: 'tool_execution_start', event: { toolCallId: 't', toolName: 'early_tool' } },
    { type: 'native', agentId: 'a', seq: 2, at: at(1), eventType: 'tool_execution_end', event: { toolCallId: 't', toolName: 'early_tool' } },
    ...Array.from({ length: 999 }, (_, index) => input(index + 2)),
  ];
  const ledger = join(run, 'evidence.jsonl');
  await writeFile(ledger, rows.map(row => JSON.stringify(row) + '\n').join(''));
  const { exportDemoData } = await import(new URL('../../website/scripts/build-trace-demo.mjs', import.meta.url).href);
  const data = await exportDemoData({ root, sanitize: false });
  assert.equal(data.summaries.bounded.timelineTotal, 1000);
  assert.equal(data.summaries.bounded.spansTruncated, false);
  const end = data.events.bounded.find(event => event.label === 'tool_execution_end');
  const source = await readFile(new URL('../../website/public/trace-demo/demo-shim.js', import.meta.url), 'utf8');
  const context: any = { URL, URLSearchParams, Response, setTimeout, location: new URL('http://demo.test/'),
    addEventListener() {}, fetch: async () => Response.json(data), EventSource: class {} };
  context.window = context;
  runInNewContext(source, context);
  const page = await (await context.fetch('/api/runs/bounded/timeline?' + new URLSearchParams({ focus: end.id }))).json();
  assert.equal(page.spans.find(span => span.kind === 'tool')?.evidenceIds.length, 2);
  assert.ok(page.spans.some(span => span.evidenceIds.includes(end.id)));

  await appendFile(ledger, JSON.stringify(input(1001)) + '\n');
  await assert.rejects(exportDemoData({ root, sanitize: false }), /1001 timeline entries;.*at most 1,000/);
  // The CLI must fail without replacing the checked-in demo bundle.
  const bundle = new URL('../../website/public/trace-demo/demo-data.json', import.meta.url);
  const before = await readFile(bundle);
  await assert.rejects(exec(process.execPath, [fileURLToPath(new URL('../../website/scripts/build-trace-demo.mjs', import.meta.url)),
    '--root', root]), error => error.code === 1 && /No demo bundle was written/.test(error.stderr));
  assert.deepEqual(await readFile(bundle), before);
});

test('HTTP query searches beyond the first page and locates a record outside the displayed time range', async (t) => {
  const { startTraceServer } = await import('../src/trace-viewer/server.mjs');
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-trace-query-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ runtimeId: 'query', agents: [{ agentId: 'a' }] }));
  const at = (index) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  await writeFile(join(root, 'evidence.jsonl'), Array.from({ length: 280 }, (_, index) => JSON.stringify({
    type: 'input', agentId: 'a', state: index < 260 ? (index % 2 ? 'failed' : 'unknown') : 'accepted',
    requestId: index === 259 ? 'last-failure' : index === 275 ? 'target-request' : `request-${index}`,
    at: at(index), seq: index + 1,
  })).join('\n') + '\n');
  const viewer = await startTraceServer({ root, port: 0 });
  t.after(() => viewer.close());
  const { runs } = await (await fetch(viewer.url + '/api/runs')).json();
  const base = viewer.url + '/api/runs/' + encodeURIComponent(runs[0].id);
  const initial = await (await fetch(base + '/events?limit=250')).json();
  assert.equal(initial.events.length, 250);
  assert.ok(initial.events.every((event) => event.requestId !== 'target-request'));
  const summary = await (await fetch(base)).json();
  assert.equal(summary.attentionTotal, 260);
  assert.equal(summary.attention.length, 100);
  const attention = await (await fetch(base + '/events?attention=1&limit=250')).json();
  assert.deepEqual([attention.events.length, attention.total, attention.hasMore], [250, 260, true]);
  const tail = await (await fetch(base + '/events?' + new URLSearchParams({ attention: '1', cursor: attention.cursor }))).json();
  assert.deepEqual([tail.events.length, tail.total, tail.hasMore], [10, 260, false]);
  assert.ok(tail.events.some(event => event.requestId === 'last-failure'));
  assert.equal(new Set([...attention.events, ...tail.events].map(event => event.id)).size, 260);
  const query = new URLSearchParams({ query: 'TARGET-REQUEST', agentId: 'a', type: 'input', limit: '250' });
  const page = await (await fetch(base + '/events?' + query)).json();
  assert.equal(page.total, 1);
  assert.equal(page.runTotal, 280);
  assert.equal(page.hasMore, false);
  const [event] = page.events;
  const window = new URLSearchParams({ from: String(Date.parse(at(0))), to: String(Date.parse(at(10))) });
  const outside = await (await fetch(base + '/timeline?' + window)).json();
  assert.ok(outside.points.every((point) => point.id !== event.id));
  const focus = await (await fetch(base + '/timeline?' + new URLSearchParams({ focus: event.id }))).json();
  assert.ok(focus.points.some((point) => point.id === event.id));
  assert.equal(focus.focus.time, Date.parse(at(275)));
  assert.ok(focus.spans.length + focus.points.length <= 1000);
  const detail = await (await fetch(base + '/records/' + encodeURIComponent(event.id))).json();
  assert.equal(detail.record.requestId, 'target-request');
  assert.equal((await fetch(base + '/timeline?from=3&to=2')).status, 400);
  assert.equal((await fetch(base + '/timeline?from=invalid')).status, 400);
  assert.equal((await fetch(base + '/events?query=' + 'x'.repeat(257))).status, 400);
  query.set('agentId', 'b');
  assert.equal((await (await fetch(base + '/events?' + query)).json()).total, 0);
});

test('installed anyswarm CLI serves read-only Run evidence and resumes a live stream', { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-trace-http-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const consumer = join(root, 'consumer');
  await mkdir(consumer);
  const { archive } = await preparePackageArchive(root);
  const archiveListing = await exec('tar', ['-tzf', archive], { maxBuffer: 4 * 1024 ** 2 });
  const files = archiveListing.stdout.trim().split('\n');
  assert.ok(files.includes('package/dist/src/trace-viewer/public/index.html'));
  assert.ok(files.includes('package/dist/src/trace-viewer/public/app.js'));
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  await exec('npm', ['install', '--offline', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', archive], {
    cwd: consumer,
    timeout: 60_000,
    maxBuffer: 4 * 1024 ** 2,
  });
  const help = await exec(join(consumer, 'node_modules/.bin/anyswarm'), ['trace', '--help'], { cwd: consumer });
  assert.match(help.stdout, /anyswarm trace/);
  const run = join(root, 'fixture');
  await mkdir(run);
  await writeFile(join(run, 'runtime.json'), JSON.stringify({
    runtimeId: 'fixture', status: 'open', config: { schemaVersion: 1 },
  }));
  const ledger = join(run, 'evidence.jsonl');
  const row = (seq) => JSON.stringify({
    seq, at: '2026-11-25T12:00:00.000Z', runtimeId: 'fixture', type: 'ready', agentId: 'root',
  });
  await writeFile(ledger, row(1) + '\n');

  const launch = async () => {
    const cli = spawn(join(consumer, 'node_modules/.bin/anyswarm'), [
      'trace', '--root', root, '--port', '0',
    ], { cwd: consumer });
    const exited = once(cli, 'exit');
    const stop = async () => {
      if (cli.exitCode !== null || cli.signalCode !== null) return;
      cli.kill();
      await exited;
    };
    t.after(stop);
    const url = await Promise.race([
      once(cli.stdout, 'data').then(([chunk]) => chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),
      exited.then(async ([code]) => {
        const errors = [];
        for await (const chunk of cli.stderr) errors.push(chunk);
        throw new Error('Viewer exited (' + code + ') ' + Buffer.concat(errors).toString());
      }),
    ]);
    assert.ok(url);
    return { url, stop };
  };

  const { url, stop } = await launch();
  const homepage = await fetch(url);
  assert.match(homepage.headers.get('content-type'), /^text\/html/);
  assert.match(await homepage.text(), /Trace Viewer/i);
  const listing = await fetch(url + '/api/runs');
  assert.equal(listing.status, 200);
  const { runs } = await listing.json();
  assert.equal(runs.length, 1);
  const api = '/api/runs/' + encodeURIComponent(runs[0].id);
  assert.equal((await fetch(url + api, { method: 'POST' })).status, 405);
  assert.equal((await fetch(url + api, { headers: { origin: 'https://other.example' } })).status, 403);
  assert.ok((await fetch(url + api + '/files?path=..%2Foutside')).status >= 400);
  const page = await (await fetch(url + api + '/events')).json();
  assert.equal(page.events.length, 1);
  const record = await fetch(url + api + '/records/' + encodeURIComponent(page.events[0].id));
  assert.equal(record.status, 200);

  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(url + api + '/live?cursor=' + encodeURIComponent(page.cursor), { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
  await appendFile(ledger, row(2));
  assert.equal((await (await fetch(url + api + '/events')).json()).events.length, 1);
  await appendFile(ledger, '\n');
  const body = stream.body.getReader();
  const decoder = new TextDecoder();
  let chunk = '';
  while (!chunk.includes('event: trace')) {
    const next = await body.read();
    assert.equal(next.done, false);
    chunk += decoder.decode(next.value, { stream: true });
  }
  const cursor = chunk.match(/^id: (.+)$/m)?.[1];
  assert.ok(cursor);
  const live = JSON.parse(chunk.match(/^data: (.+)$/m)[1]);
  assert.equal(live.events.length, 1);
  assert.notEqual(live.events[0].id, page.events[0].id);
  controller.abort();
  await stop();

  const restarted = await launch();
  await appendFile(ledger, row(4) + '\n');
  const resumed = await fetch(restarted.url + api + '/live?cursor=' + encodeURIComponent(page.cursor), {
    headers: { 'Last-Event-ID': cursor },
    signal: AbortSignal.timeout(4000),
  });
  const resumedBody = resumed.body.getReader();
  const decoder2 = new TextDecoder();
  let resumedChunk = '';
  while (!resumedChunk.includes('event: trace')) {
    const next = await resumedBody.read();
    assert.equal(next.done, false);
    resumedChunk += decoder2.decode(next.value, { stream: true });
  }
  const resumedPage = JSON.parse(resumedChunk.match(/^data: (.+)$/m)[1]);
  assert.ok(resumedPage.events.length >= 1);
  assert.ok(resumedPage.events.every((event) => event.id !== live.events[0].id));
  await resumedBody.cancel();
});

test('command helpers support positional root, SSH forwarding hint, validation and rebuilt assets', async (t) => {
  const { formatSshHint, runTraceCommand } = await import('../src/trace-viewer/command.mjs');
  assert.equal(formatSshHint(8787, {}), null);
  const hint = formatSshHint(9090, {
    SSH_CONNECTION: '10.0.0.2 51234 192.168.1.50 22',
    USER: 'alice',
  });
  assert.match(hint, /ssh -N -L 9090:127\.0\.0\.1:9090 your-ssh-alias/);
  assert.match(hint, /custom port or jump host/);
  assert.doesNotMatch(hint, /192\.168\.1\.50/);

  const root = fileURLToPath(new URL('../../test/fixtures/trace-viewer/runs', import.meta.url));
  const viewer = await runTraceCommand([root, '--port', '0']);
  t.after(() => viewer.close());
  assert.match(viewer.url, /^http:\/\/127\.0\.0\.1:\d+$/);

  const port = new URL(viewer.url).port;
  await assert.rejects(
    runTraceCommand([root, '--port', port]),
    /already in use on 127\.0\.0\.1/,
  );

  const [html, js, css] = await Promise.all([
    fetch(viewer.url + '/'),
    fetch(viewer.url + '/app.js'),
    fetch(viewer.url + '/style.css'),
  ]);
  assert.equal(html.status, 200);
  assert.equal(js.status, 200);
  assert.equal(css.status, 200);
  assert.match(html.headers.get('content-security-policy'), /default-src 'none'/);
  const markup = await html.text();
  assert.match(markup, /minimap-wrap/);
  assert.match(markup, /ins-mode-struct/);
});
