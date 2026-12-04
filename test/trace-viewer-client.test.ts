import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

async function runListClient(fetcher: (path: string) => Promise<Response>, hash = '') {
  const source = await readFile(new URL('../../src/trace-viewer/public/app.js', import.meta.url), 'utf8');
  const nodes = new Map<string, any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const timers = new Map<number, { callback: () => unknown; ms: number }>();
  let timerId = 0;
  const location = new URL('http://viewer.test/' + hash);
  const element = (key = '', tag = 'div'): any => {
    let text = '';
    return {
      tagName: tag.toUpperCase(), id: key.startsWith('#') ? key.slice(1) : '',
      value: '', checked: false, hidden: false, children: [], dataset: {}, style: {},
      attributes: new Map(), scrollTop: 0,
      classList: { add() {}, remove() {}, toggle() {} },
      get textContent() { return text + this.children.map((child: any) => child.textContent).join(''); },
      set textContent(value) { text = String(value); this.children = []; },
      get childElementCount() { return this.children.length; },
      get firstChild() { return this.children[0]; },
      addEventListener(type: string, listener: (...args: any[]) => unknown) { listeners.set(`${key}:${type}`, listener); },
      setAttribute(name: string, value: string) { this.attributes.set(name, value); },
      append(...children: any[]) { this.children.push(...children); },
      replaceChildren(...children: any[]) { text = ''; this.children = children; },
      focus() { document.activeElement = this; },
    };
  };
  const tabs = ['timeline', 'events', 'collaboration', 'artifacts'].map(view => {
    const node = element('tab-' + view, 'button'); node.dataset.view = view; return node;
  });
  const panels = tabs.map(tab => element('#' + tab.dataset.view + '-panel'));
  const document: any = {
    visibilityState: 'visible', activeElement: null, documentElement: { dataset: {} },
    querySelectorAll(selector: string) {
      if (selector === '[data-view]') return tabs;
      if (selector === '.view-panel') return panels;
      if (selector === '[data-report-action]') {
        const descendants = (node: any): any[] => [node, ...(node.children ?? []).flatMap(descendants)];
        return [...nodes.values()].flatMap(descendants).filter(node => node.dataset?.reportAction);
      }
      return [];
    },
    querySelector(selector: string) {
      if (!nodes.has(selector)) nodes.set(selector, element(selector));
      return nodes.get(selector);
    },
    createElement: (tag: string) => element('', tag),
    createTextNode: (text: string) => ({ textContent: text }),
    addEventListener(type: string, listener: (...args: any[]) => unknown) { listeners.set('document:' + type, listener); },
  };
  const history: any = {
    state: null,
    pushState(value: unknown, _title: string, hash: string) { this.state = value; location.hash = hash; },
    replaceState(value: unknown, _title: string, hash: string) { this.state = value; location.hash = hash; },
  };
  const context: any = {
    URLSearchParams, location, history, document,
    setTimeout(callback: () => unknown, ms: number) { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
    matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null },
    addEventListener(type: string, listener: (...args: any[]) => unknown) { listeners.set('window:' + type, listener); },
    fetch: fetcher,
  };
  context.window = context;
  runInNewContext(source + '\nglobalThis.client = {state, loadRuns, openRun, renderRuns, renderSummary, saveNavigation};', context);
  await setImmediate();
  return {
    client: context.client, nodes, document, tabs, panels, location, listeners, timers,
    async tick() {
      const timer = [...timers].find(([, timer]) => timer.ms === 2000);
      assert.ok(timer, 'visible page schedules the next list refresh');
      timers.delete(timer[0]);
      timer[1].callback();
      await context.client.loadRuns();
    },
  };
}

test('new Runs refresh automatically without resetting the current view, filter, scroll or focus', async () => {
  let runs: any[] = [];
  let requests = 0;
  const fixture = await runListClient(async path => {
    assert.equal(path, '/api/runs');
    requests++;
    return Response.json({ runs, root: '/saved/runs', rootStatus: runs.length ? 'ready' : 'missing' });
  });
  assert.equal(fixture.nodes.get('#run-count').textContent, 'RUNS (0)');
  assert.equal(fixture.nodes.get('#run-root').textContent, '/saved/runs');
  assert.match(fixture.nodes.get('#empty-help').textContent, /does not exist yet/);

  const { state } = fixture.client;
  const selected = { id: 'keep', runtimeId: 'keep', status: 'open' };
  state.run = selected;
  Object.assign(state, { view: 'events', winStart: 123, winEnd: 456, inspection: { kind: 'record', key: 'saved' }, follow: false });
  fixture.nodes.get('#run-search').value = 'keep';
  runs = [{ id: 'keep', label: 'Keep selected', status: 'open', agentCount: 1 }];
  await fixture.tick();
  const card = fixture.nodes.get('#runs').children[0];
  card.focus();
  fixture.nodes.get('#runs').scrollTop = 55;
  runs.push({ id: 'other', label: 'Another Run', status: 'closed', agentCount: 1 });
  await fixture.tick();
  assert.equal(requests, 3);
  assert.equal(fixture.nodes.get('#run-count').textContent, 'RUNS (1)', 'the active list filter survives polling');
  assert.equal(fixture.document.activeElement.dataset.runId, 'keep');
  assert.equal(fixture.nodes.get('#runs').scrollTop, 55);
  assert.equal(state.run, selected);
  assert.deepEqual([state.view, state.winStart, state.winEnd, state.follow, state.inspection.key], ['events', 123, 456, false, 'saved']);

  const stableCard = fixture.nodes.get('#runs').children[0];
  await fixture.tick();
  assert.equal(fixture.nodes.get('#runs').children[0], stableCard, 'unchanged list data does not replace focused DOM');
  fixture.listeners.get('window:pagehide')!();
  assert.equal(fixture.timers.size, 0);
});

test('list polling shares slow requests, pauses with page lifecycle and preserves the last data on failure', async () => {
  const gate = Promise.withResolvers<Response>();
  let requests = 0;
  let unavailable = false;
  const fixture = await runListClient(async () => {
    requests++;
    if (requests === 1) return gate.promise;
    return unavailable ? Response.json({ error: 'Run root is unreadable' }, { status: 403 })
      : Response.json({ runs: [{ id: 'a' }, { id: 'b' }], root: '/saved/runs', rootStatus: 'ready' });
  });
  const pending = fixture.client.loadRuns();
  assert.equal(fixture.client.loadRuns(), pending);
  assert.equal(fixture.listeners.get('#refresh:click')!(), pending);
  fixture.document.visibilityState = 'hidden';
  fixture.listeners.get('document:visibilitychange')!();
  gate.resolve(Response.json({ runs: [{ id: 'a' }, { id: 'b' }], root: '/saved/runs', rootStatus: 'ready' }));
  await pending;
  assert.equal(requests, 1);
  assert.equal(fixture.timers.size, 0);

  fixture.document.visibilityState = 'visible';
  fixture.listeners.get('document:visibilitychange')!();
  await fixture.client.loadRuns();
  assert.equal(requests, 2);
  unavailable = true;
  await fixture.tick();
  assert.equal(fixture.client.state.runs.length, 2);
  assert.equal(fixture.nodes.get('#run-count').textContent, 'RUNS (2)');
  assert.equal(fixture.nodes.get('#run-root').textContent, '/saved/runs');
  assert.equal(fixture.nodes.get('#run-list-error').hidden, false);
  assert.match(fixture.nodes.get('#run-list-error').textContent, /unreadable/);
  fixture.listeners.get('window:pagehide')!();
  assert.equal(fixture.timers.size, 0);
  unavailable = false;
  fixture.listeners.get('window:pageshow')!();
  await fixture.client.loadRuns();
  assert.equal(requests, 4);
  assert.equal(fixture.nodes.get('#run-list-error').hidden, true);
  assert.equal(fixture.timers.size, 1);
  fixture.listeners.get('window:pagehide')!();
});

test('a report-only deep link stays open after Runtime deduplication and shows recorded results without invented metrics', async () => {
  const id = '/harness/saved-report';
  const report: any = {
    kind: 'harness', id, runId: 'saved-report', label: 'Editable example', harness: 'editable-example', status: 'failed',
    outcome: { status: 'failed', reason: 'validation-failed', result: { message: '<b>literal result</b>' }, failure: { code: 'CHECK_FAILED', message: 'Validation failed' } },
    cleanup: 'pending', export: { status: 'complete' }, verification: { acceptance: { status: 'failed' } },
    pendingResources: { pending: ['unconfirmed-sandbox'] },
    files: [{ path: 'project-run.json', bytes: 100 }, {
      path: 'candidates/candidate-42.patch', label: 'Winning patch', kind: 'artifact',
      availability: 'available', sha256: 'a'.repeat(64),
    }],
    agents: [], members: [], spans: [], points: [], relations: [],
  };
  const requests: string[] = [];
  const fixture = await runListClient(async path => {
    requests.push(path);
    if (path === '/api/runs') return Response.json({ runs: [{ id: 'saved-report/runtime', runtimeId: 'runtime', status: 'closed' }], root: '/saved/runs', rootStatus: 'ready' });
    assert.equal(path, '/api/runs/' + encodeURIComponent(id));
    return Response.json(report);
  }, '#run=' + encodeURIComponent(id));
  await fixture.client.loadRuns();
  assert.equal(fixture.client.state.run.id, id, 'the requested report need not remain in the deduplicated list');
  assert.equal(fixture.client.state.view, 'artifacts');
  assert.equal(fixture.nodes.get('#run-subtitle').textContent, 'HARNESS RUN saved-report');
  assert.match(fixture.nodes.get('#gaps').textContent, /No Runtime record found/);
  const status = fixture.nodes.get('#status-strip').textContent;
  assert.match(status, /pending/);
  assert.doesNotMatch(status, /Instances|Duration|Model|Last recorded/);
  assert.match(fixture.nodes.get('#outcome').textContent, /<b>literal result<\/b>/);
  assert.match(fixture.nodes.get('#outcome').textContent, /CHECK_FAILED/);
  assert.match(fixture.nodes.get('#outcome').textContent, /unconfirmed-sandbox/);
  const files = fixture.nodes.get('#files').textContent;
  assert.ok(files.includes('Winning patch · candidates/candidate-42.patch · available · SHA-256 ' + 'a'.repeat(64)));
  assert.doesNotMatch(files, /candidate 8/);
  assert.equal(fixture.nodes.get('#follow').hidden, true);
  assert.equal(fixture.tabs.filter(tab => !tab.hidden).map(tab => tab.dataset.view).join(','), 'artifacts');
  assert.equal(requests.some(path => /\/(events|timeline|live)(?:\?|$)/.test(path)), false);
  fixture.client.saveNavigation();
  assert.equal(new URLSearchParams(fixture.location.hash.slice(1)).has('from'), false);
  assert.equal(new URLSearchParams(fixture.location.hash.slice(1)).has('to'), false);
  const savedHash = fixture.location.hash;
  report.linkedRuntime = { id: 'saved-report/runtime', runtimeId: 'runtime' };
  await fixture.tick();
  assert.equal(fixture.client.state.run.id, id);
  assert.equal(fixture.location.hash, savedHash);
  assert.match(fixture.nodes.get('#gaps').textContent, /Open Runtime trace/);
  assert.doesNotMatch(fixture.nodes.get('#gaps').textContent, /No Runtime record found/);
  fixture.listeners.get('window:pagehide')!();
});

test('a list refresh does not refresh the previous report while another Run is opening', async () => {
  const next = Promise.withResolvers<Response>();
  const requests: string[] = [];
  const report = (id: string) => ({ id, kind: 'harness', runId: id, harness: 'example',
    outcome: { status: 'completed', result: id }, cleanup: 'complete', files: [] });
  const fixture = await runListClient(async path => {
    requests.push(path);
    if (path === '/api/runs') return Response.json({ runs: [{ id: 'first' }, { id: 'next' }] });
    if (path === '/api/runs/next') return next.promise;
    assert.equal(path, '/api/runs/first');
    return Response.json(report('first'));
  });
  await fixture.client.openRun('first');
  const opening = fixture.client.openRun('next');
  await fixture.tick();
  assert.equal(requests.filter(path => path === '/api/runs/first').length, 1);
  next.resolve(Response.json(report('next')));
  await opening;
  assert.equal(fixture.client.state.run.id, 'next');
  fixture.listeners.get('window:pagehide')!();
});

test('report updates preserve focused actions and show recorded Runtime association gaps', async () => {
  const report: any = {
    kind: 'harness', id: '/harness/report', runId: 'report', harness: 'example',
    outcome: { status: 'completed', result: 'Saved answer' }, cleanup: 'pending',
    linkedRuntime: { id: 'report/runtime', runtimeId: 'runtime' },
    verification: { status: 'pending' }, files: [{ path: 'project-run.json' }],
  };
  const fixture = await runListClient(async path => path === '/api/runs'
    ? Response.json({ runs: [], root: '/saved/runs', rootStatus: 'ready' })
    : Response.json(report));
  await fixture.client.openRun(report.id);
  const action = (key: string) => fixture.document.querySelectorAll('[data-report-action]')
    .find((node: any) => node.dataset.reportAction === key);
  const runtime = action('runtime');
  runtime.focus();
  report.cleanup = 'complete';
  await fixture.tick();
  assert.notEqual(fixture.document.activeElement, runtime, 'focus moves to the replacement button');
  assert.equal(fixture.document.activeElement, action('runtime'));

  const verification = action('verification');
  verification.focus();
  report.verification = { status: 'passed' };
  await fixture.tick();
  assert.notEqual(fixture.document.activeElement, verification);
  assert.equal(fixture.document.activeElement, action('verification'));

  const file = fixture.nodes.get('#files').children[0];
  file.focus();
  delete report.linkedRuntime;
  report.gaps = [{ kind: 'runtime-association-conflict', message: 'Conflicting Runtime identities. No unique matching Runtime record.' }];
  await fixture.tick();
  assert.equal(fixture.document.activeElement, fixture.nodes.get('#files').children[0]);
  assert.notEqual(fixture.document.activeElement, file);
  assert.match(fixture.nodes.get('#gaps').textContent, /Conflicting Runtime identities/);
  assert.doesNotMatch(fixture.nodes.get('#gaps').textContent, /No Runtime record found/);
  assert.equal(fixture.client.state.run.id, report.id);
  fixture.listeners.get('window:pagehide')!();
});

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
