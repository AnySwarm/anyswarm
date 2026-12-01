import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

test('one live update fetches the new timeline tail while preserving a zoomed window', async () => {
  const source = await readFile(new URL('../../src/trace-viewer/public/app.js', import.meta.url), 'utf8');
  const base = Date.parse('2026-01-01T00:00:00Z');
  const at = (offset: number) => new Date(base + offset).toISOString();
  const span = (id: string, start: number, end: number) => ({
    id, kind: 'tool', agentId: 'a', label: id, startedAt: at(start), endedAt: at(end), evidenceIds: [id],
  });
  const old = span('old', 0, 60000);
  const added = span('new', 100000, 120000);
  for (const locked of [false, true]) {
    const requests: URL[] = [];
    const nodes = new Map();
    let finishRefresh: () => void;
    let failRefresh: (error: unknown) => void;
    const refreshed = new Promise<void>((resolve, reject) => { finishRefresh = resolve; failRefresh = reject; });
    const context: any = {
      URLSearchParams, setTimeout, clearTimeout,
      location: new URL('http://viewer.test/'),
      document: {
        documentElement: { dataset: {} },
        querySelectorAll: () => [],
        querySelector(selector: string) {
          if (!nodes.has(selector)) nodes.set(selector, { value: '', addEventListener() {},
            classList: { add() {}, remove() {}, toggle() {} } });
          return nodes.get(selector);
        },
      },
      matchMedia: () => ({ matches: false }),
      localStorage: { getItem: () => null },
      addEventListener() {},
      EventSource: class {
        listeners = new Map();
        addEventListener(name: string, handler: any) { this.listeners.set(name, handler); }
        close() {}
      },
      fetch: async (path: string) => {
        const url = new URL(path, 'http://viewer.test');
        if (url.pathname === '/api/runs') return Response.json({ runs: [] });
        if (url.pathname === '/api/runs/live') return Response.json({ id: 'live',
          startedAt: at(0), latestAt: at(120000), agents: [], spans: [old, added], points: [] });
        assert.equal(url.pathname, '/api/runs/live/timeline');
        requests.push(url);
        const from = Number(url.searchParams.get('from'));
        const to = Number(url.searchParams.get('to'));
        return Response.json({ spans: [old, added].filter(item =>
          Date.parse(item.startedAt) <= to && Date.parse(item.endedAt) >= from), points: [], from, to });
      },
      finishRefresh: () => finishRefresh(),
      failRefresh: (error: unknown) => failRefresh(error),
    };
    context.window = context;
    // Exercise the shipped page's data and SSE logic; DOM rendering is outside this Node test.
    runInNewContext(source + `\nrenderRuns = renderSummary = renderTimelineArea = () => {};
      renderEvents = finishRefresh; showError = failRefresh;
      globalThis.fixture = { state, rebuildTimelineModel, connectLive };`, context);
    await setImmediate();
    const { state, rebuildTimelineModel, connectLive } = context.fixture;
    state.run = { id: 'live', startedAt: at(0), latestAt: at(60000) };
    state.timelinePage = { spans: [old], points: [] };
    rebuildTimelineModel(true);
    if (locked) { state.winStart = 10000; state.winEnd = 20000; }
    connectLive('cursor');
    state.stream.listeners.get('trace')({ data: JSON.stringify({ events: [{ id: 'new' }], total: 2 }) });
    await refreshed;
    assert.equal(requests.length, 1);
    assert.equal(state.domainEnd, base + 120000);
    assert.equal(Number(requests[0].searchParams.get('from')), base + (locked ? 10000 : 0));
    assert.equal(Number(requests[0].searchParams.get('to')), base + (locked ? 20000 : 120000));
    assert.equal(state.winStart, locked ? 10000 : 0);
    assert.equal(state.winEnd, locked ? 20000 : 120000);
    assert.equal(state.timelineItems.some(item => item.id === 'new'), !locked);
    assert.ok(state.events.some(item => item.id === 'new'));
  }
});

test('request inspection preserves Responses and Chat content, schema and exact before/after differences', async () => {
  const source = await readFile(new URL('../../src/trace-viewer/public/app.js', import.meta.url), 'utf8');
  const nodes = new Map();
  const context: any = { URLSearchParams, setTimeout, clearTimeout, location: new URL('http://viewer.test/'),
    document: { documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector(selector: string) {
      if (!nodes.has(selector)) nodes.set(selector, { value: '', addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
      return nodes.get(selector);
    } }, matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null }, addEventListener() {},
    fetch: async () => Response.json({ runs: [] }),
  };
  context.window = context;
  runInNewContext(source + '\nglobalThis.inspectRequest = requestEvidence; globalThis.viewerFixture = {state, timelineLanes};', context);
  context.viewerFixture.state.run = { agents: [{ id: 'a', memberId: 'm' }, { id: 'b', memberId: 'm' }], members: [{ id: 'm', label: 'Worker', instances: [{ agentId: 'a' }, { agentId: 'b' }] }] };
  assert.equal(context.viewerFixture.timelineLanes().length, 1);
  assert.equal(context.viewerFixture.timelineLanes()[0].instanceIds.length, 2);
  context.viewerFixture.state.memberView = 'instances';
  assert.equal(context.viewerFixture.timelineLanes().length, 2);
  const before = { model: 'controlled', instructions: 'Exact system instruction', input: 'hello', reasoning: { effort: 'high' }, tools: [{ type: 'function', name: 'lookup', description: 'Find a record', parameters: { type: 'object' } }], max_output_tokens: 32 };
  const result = context.inspectRequest({ before, after: { ...before, max_output_tokens: 16 } });
  assert.equal(result.protocol, 'Responses');
  assert.equal(result.messages[0].text, 'hello');
  assert.equal(result.instructions, before.instructions);
  assert.equal(result.tools[0].parameters.type, 'object');
  assert.deepEqual(JSON.parse(JSON.stringify(result.changes)), [{ path: '/max_output_tokens', before: 32, after: 16 }]);
  const chat = context.inspectRequest({ after: { model: 'chat', messages: [{ role: 'system', content: 'Policy' }, { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/example' } }] }], reasoning_effort: 'low', max_completion_tokens: 19 } });
  assert.equal(chat.protocol, 'Chat Completions');
  assert.equal(chat.messages[0].text, 'Policy');
  assert.match(chat.messages[1].text, /image_url/);
  assert.equal(chat.reasoning, 'low');
  assert.equal(context.inspectRequest({ after: { input: [] } }).messages.length, 0);
  assert.equal(context.inspectRequest({ after: { input: null } }).input, null);
});
