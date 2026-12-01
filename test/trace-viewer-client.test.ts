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

test('evidence positions restore filters and selection and ignore superseded navigation', async () => {
  const source = await readFile(new URL('../../src/trace-viewer/public/app.js', import.meta.url), 'utf8');
  const origin = 'http://viewer.test';
  const location = new URL(origin);
  const base = Date.parse('2026-01-01T00:00:00Z');
  const nodes = new Map();
  const opened: string[][] = [];
  const summaries = (id: string) => ({ id, startedAt: new Date(base).toISOString(),
    latestAt: new Date(base + 60000).toISOString(), members: [{ id: 'member' }], agents: [{ id: 'agent' }], spans: [], points: [] });
  const olderTimeline = Promise.withResolvers<void>();
  const olderStarted = Promise.withResolvers<void>();
  const entries: { hash: string; state: any }[] = [{ hash: '', state: null }];
  let entry = 0;
  const listeners = new Map<string, (...args: any[]) => unknown>();
  let copied = '';
  const history = {
    get state() { return entries[entry].state; },
    pushState(value: unknown, _title: string, hash: string) {
      entries.splice(++entry, entries.length, { hash, state: value });
      location.hash = hash;
    },
    replaceState(value: unknown, _title: string, hash: string) {
      entries[entry] = { hash, state: value };
      location.hash = hash;
    },
  };
  const context: any = {
    URLSearchParams, setTimeout, clearTimeout, location,
    history,
    navigator: { clipboard: { writeText: async (text: string) => { copied = text; } } },
    document: { documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector(selector: string) {
      if (!nodes.has(selector)) nodes.set(selector, { value: '', addEventListener(type: string, listener: (...args: any[]) => unknown) {
        listeners.set(`${selector}:${type}`, listener);
      }, classList: { add() {}, remove() {}, toggle() {} } });
      return nodes.get(selector);
    } },
    matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null }, addEventListener() {},
    async fetch(path: string) {
      const { pathname } = new URL(path, origin);
      if (pathname === '/api/runs') return Response.json({ runs: [] });
      if (pathname === '/api/runs/missing') return Response.json({ error: 'Missing run' }, { status: 404 });
      const id = pathname.split('/')[3];
      return Response.json(summaries(id));
    },
    async timeline(id: string) {
      if (id !== 'older') return;
      olderStarted.resolve();
      await olderTimeline.promise;
    },
    record: (...values: string[]) => { opened.push(values); },
  };
  context.window = context;
  runInNewContext(source + `\nrenderRuns = renderSummary = renderTimelineSearch = connectLive = () => {};
    loadPage = loadTimelineSearch = async () => {};
    loadTimelineWindow = async () => timeline(state.run.id);
    switchView = view => { state.view = view; };
    inspectRecord = async (id, identity) => { state.inspection = { kind: 'record', key: id, identity }; record(id, identity); };
    globalThis.navigationFixture = { state, openRun, saveNavigation, restoreNavigation, navigationParameters };`, context);
  await setImmediate();
  const { state, openRun, saveNavigation, restoreNavigation } = context.navigationFixture;
  await openRun('current');
  Object.assign(state, { view: 'events', scale: 'duration', memberView: 'instances', memberFilter: 'member',
    agentFilter: 'agent', trackFilter: 'model', timelineSearch: 'timeline query', winStart: 1000, winEnd: 2000,
    inspection: { kind: 'record', key: 'later-page', identity: 'source-identity' } });
  nodes.get('#agent-filter').value = 'agent';
  nodes.get('#type-filter').value = 'model';
  nodes.get('#event-search').value = 'ledger query';
  nodes.get('#attention-filter').checked = true;
  saveNavigation();
  const saved = location.hash;
  const savedEntry = entry;
  assert.equal(new URLSearchParams(saved.slice(1)).has('search'), false);
  assert.equal(new URLSearchParams(saved.slice(1)).has('query'), false);
  assert.equal(saved.includes('timeline+query'), false);
  assert.equal(saved.includes('ledger+query'), false);
  assert.equal(history.state.traceNavigation.search, 'timeline query');
  assert.equal(history.state.traceNavigation.query, 'ledger query');
  await listeners.get('#copy-evidence-link:click')!();
  assert.equal(copied, location.href);
  assert.equal(copied.includes('query'), false);
  await openRun('another');
  entry = savedEntry;
  location.hash = entries[entry].hash;
  await restoreNavigation();
  assert.equal(state.view, 'events');
  assert.equal(state.memberView, 'instances');
  assert.equal(state.memberFilter, 'member');
  assert.equal(state.agentFilter, 'agent');
  assert.equal(state.trackFilter, 'model');
  assert.equal(state.timelineSearch, 'timeline query');
  assert.equal(nodes.get('#agent-filter').value, 'agent');
  assert.equal(nodes.get('#type-filter').value, 'model');
  assert.equal(nodes.get('#event-search').value, 'ledger query');
  assert.equal(nodes.get('#attention-filter').checked, true);
  assert.equal(state.winStart, 1000);
  assert.equal(state.winEnd, 2000);
  assert.deepEqual(opened, [['later-page', 'source-identity']]);
  assert.equal(location.hash, saved);

  // Search-only changes make distinct history entries with the same shareable URL.
  state.timelineSearch = 'private newer timeline';
  nodes.get('#event-search').value = 'private newer ledger';
  saveNavigation();
  const newerEntry = entry;
  assert.equal(location.hash, saved);
  entry = savedEntry;
  location.hash = entries[entry].hash;
  await Promise.all([restoreNavigation(), restoreNavigation()]); // popstate + hashchange
  assert.equal(state.timelineSearch, 'timeline query');
  assert.equal(nodes.get('#event-search').value, 'ledger query');
  entry = newerEntry;
  location.hash = entries[entry].hash;
  await restoreNavigation();
  assert.equal(state.timelineSearch, 'private newer timeline');
  assert.equal(nodes.get('#event-search').value, 'private newer ledger');
  await openRun('current', context.navigationFixture.navigationParameters()); // refresh
  assert.equal(state.timelineSearch, 'private newer timeline');

  // A copied URL carries no search state; unrelated entry state cannot supply it.
  history.replaceState({ traceNavigation: { hash: '#run=another', search: 'foreign', query: 'foreign' } }, '', saved);
  await openRun('current', context.navigationFixture.navigationParameters());
  assert.equal(state.timelineSearch, '');
  assert.equal(nodes.get('#event-search').value, '');

  // Import old links once, scrub them before copy, then retain text only locally.
  location.hash = saved + '&search=legacy-secret&query=legacy-event-secret';
  await restoreNavigation();
  assert.equal(location.hash, saved);
  assert.equal(state.timelineSearch, 'legacy-secret');
  assert.equal(nodes.get('#event-search').value, 'legacy-event-secret');
  await listeners.get('#copy-evidence-link:click')!();
  assert.equal(copied, location.href);
  assert.equal(copied.includes('legacy'), false);
  await openRun('current', context.navigationFixture.navigationParameters());
  assert.equal(state.timelineSearch, 'legacy-secret');

  const older = openRun('older', new URLSearchParams('view=artifacts&selection=record&key=stale'));
  await olderStarted.promise;
  await openRun('newer', new URLSearchParams('view=events&selection=record&key=current'));
  olderTimeline.resolve();
  await older;
  assert.equal(state.run.id, 'newer');
  assert.equal(state.view, 'events');
  assert.equal(state.inspection.key, 'current');
  assert.deepEqual(opened.slice(-2).map(values => values[0]), ['later-page', 'current']);

  await assert.rejects(openRun('missing'), /Missing run/);
  assert.equal(state.restoring, false);
});
