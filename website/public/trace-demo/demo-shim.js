(() => {
  function utf8FilePage(bytes, limit) {
  let end = Math.min(bytes.length, limit);
  const continuation = byte => (byte & 0xc0) === 0x80;
  if (end < bytes.length && continuation(bytes[end])) {
    let start = end;
    while (start > Math.max(0, end - 3) && continuation(bytes[start])) start--;
    const lead = bytes[start];
    const width = lead >= 0xc2 && lead <= 0xdf ? 2
      : lead >= 0xe0 && lead <= 0xef ? 3
      : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
    if (start < end && start + width > end && start + width <= bytes.length &&
        bytes.subarray(start + 1, start + width).every(continuation)) {
      end = start || width;
    }
  }
  return {
    text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, end)),
    bytesRead: end,
  };
}
  const params = new URLSearchParams(window.location.search);
  const requestedRun = params.get('run');
  const isEmbed = params.get('embed') === '1';

  if (requestedRun && !window.location.hash) {
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search + '#run=' + encodeURIComponent(requestedRun),
    );
  }
  if (isEmbed) {
    document.documentElement.classList.add('embed-mode');
  }

  function postHeight() {
    if (!isEmbed || window.parent === window) return;
    const main = document.getElementById('run-view') || document.body;
    const inspector = document.getElementById('inspector');
    const mainH = Math.ceil(main.scrollHeight + 24);
    const minH = inspector && !inspector.hidden ? 560 : 440;
    const height = Math.max(minH, Math.min(920, mainH));
    window.parent.postMessage({ type: 'anyswarm:trace-height', height }, window.location.origin);
  }

  // Receive theme sync and external view-tab switches from parent documentation frame.
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    if (!event.data || typeof event.data !== 'object') return;
    if (event.data.type === 'anyswarm:theme' && (event.data.theme === 'light' || event.data.theme === 'dark')) {
      document.documentElement.dataset.theme = event.data.theme;
    }
    if (event.data.type === 'anyswarm:trace-view' && typeof event.data.view === 'string') {
      const btn = document.querySelector('[data-view="' + event.data.view + '"]');
      if (btn) {
        btn.click();
        setTimeout(postHeight, 60);
      }
    }
  });

  let dataPromise = null;
  function loadData() {
    if (!dataPromise) {
      dataPromise = fetch('./demo-data.json').then((res) => {
        if (!res.ok) throw new Error('Failed to load Trace Viewer demo data (' + res.status + ')');
        return res.json();
      });
    }
    return dataPromise;
  }

  function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const LIFECYCLE_KINDS = new Set(['spawn', 'stop', 'event', 'runtime', 'session-archive', 'lifecycle']);

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input?.url || '';
    const parsed = new URL(rawUrl, window.location.href);
    if (!parsed.pathname.startsWith('/api/')) {
      return nativeFetch(input, init);
    }

    const data = await loadData();
    if (parsed.pathname === '/api/runs') {
      return jsonResponse({ runs: data.runs });
    }

    const match = /^\/api\/runs\/([^/]+)(?:\/(events|timeline|records|files)(?:\/([^/]+))?)?$/.exec(parsed.pathname);
    if (!match) return jsonResponse({ error: 'Route not found' }, 404);

    const runId = decodeURIComponent(match[1]);
    const resource = match[2];
    const encodedRecord = match[3];

    if (!resource) {
      const summary = data.summaries[runId];
      return summary ? jsonResponse(summary) : jsonResponse({ error: 'Run not found' }, 404);
    }

    if (resource === 'events') {
      const all = data.events[runId] || [];
      const agentId = parsed.searchParams.get('agentId') || '';
      const memberId = parsed.searchParams.get('memberId') || '';
      const attention = parsed.searchParams.get('attention') === '1';
      const type = parsed.searchParams.get('type') || '';
      const query = (parsed.searchParams.get('query') || '').trim().toLowerCase();
      if (query.length > 256) return jsonResponse({ error: 'query must contain at most 256 characters' }, 400);
      const filtered = all.filter((ev) => {
        if (agentId && ev.agentId !== agentId) return false;
        if (attention && !/fail|error|unknown|reject|interrupt|abort/i.test(ev.status)) return false;
        if (type) {
          if (type === 'lifecycle') {
            if (!LIFECYCLE_KINDS.has(ev.kind) && !LIFECYCLE_KINDS.has(ev.type)) return false;
          } else if (ev.kind !== type && ev.type !== type) {
            return false;
          }
        }
        const agent = data.summaries[runId]?.agents?.find((item) => item.id === ev.agentId);
        if (memberId && agent?.memberId !== memberId) return false;
        return [ev.label, ev.kind, ev.type, ev.agentId, agent?.label, agent?.profile,
          ev.requestId, ev.inputId, ev.operationId, ev.service && ev.service + '.' + (ev.operation || ''), ev.toolName, ev.model]
          .map((value) => typeof value === 'string' ? value.slice(0, 256) : '').join(' ').toLowerCase().includes(query);
      });
      const cursor = Math.max(0, Number(parsed.searchParams.get('cursor') || 0) || 0);
      const limit = Math.min(1000, Math.max(1, Number(parsed.searchParams.get('limit') || 100) || 100));
      const slice = filtered.slice(cursor, cursor + limit);
      const nextCursor = cursor + slice.length;
      return jsonResponse({
        events: slice,
        cursor: String(nextCursor),
        hasMore: nextCursor < filtered.length,
        total: filtered.length,
        runTotal: all.length,
      });
    }

    if (resource === 'timeline') {
      const summary = data.summaries[runId];
      if (!summary) return jsonResponse({ error: 'Run not found' }, 404);
      const entries = [...(summary.spans || []), ...(summary.points || [])];
      const start = (item) => Date.parse(item.time || item.startedAt);
      const compare = (a, b) => start(a) - start(b) || a.id.localeCompare(b.id);
      let from = parsed.searchParams.has('from') ? Number(parsed.searchParams.get('from')) : undefined;
      let to = parsed.searchParams.has('to') ? Number(parsed.searchParams.get('to')) : undefined;
      const agentId = parsed.searchParams.get('agentId');
      const focus = parsed.searchParams.get('focus');
      let focusedEvent;
      let focusedEntry;
      if (focus) {
        focusedEvent = (data.events[runId] || []).find((event) => event.id === focus);
        if (!focusedEvent) return jsonResponse({ error: 'Record was not found' }, 404);
        focusedEntry = entries.find((item) => item.evidenceIds?.includes(focus));
        if (!focusedEntry && Number.isFinite(Date.parse(focusedEvent.time))) {
          focusedEntry = { ...focusedEvent, time: focusedEvent.time, evidenceIds: [focus] };
          entries.push(focusedEntry);
        }
        if (focusedEntry && from === undefined && to === undefined) {
          from = start(focusedEntry) - 10000;
          to = (Date.parse(focusedEntry.endedAt) || start(focusedEntry)) + 20000;
        }
      }
      const matches = entries.filter((item) => {
        const end = Object.hasOwn(item, 'time') ? start(item) : Date.parse(item.endedAt || summary.latestAt) || start(item);
        return Number.isFinite(start(item)) && (!agentId || item.agentId === agentId) &&
          (from === undefined || end >= from) && (to === undefined || start(item) <= to);
      }).sort(compare);
      const selected = matches.slice(-1000);
      if (focusedEntry && matches.includes(focusedEntry) && !selected.includes(focusedEntry)) {
        selected[0] = focusedEntry;
        selected.sort(compare);
      }
      return jsonResponse({
        spans: selected.filter((item) => !Object.hasOwn(item, 'time')),
        points: selected.filter((item) => Object.hasOwn(item, 'time')),
        total: matches.length, truncated: matches.length > 1000, limit: 1000, from, to,
        ...(focusedEvent ? { focus: { recordId: focus, agentId: focusedEvent.agentId,
          time: Number.isFinite(Date.parse(focusedEvent.time)) ? Date.parse(focusedEvent.time) : null } } : {}),
      });
    }

    if (resource === 'records' && encodedRecord) {
      const recordId = decodeURIComponent(encodedRecord);
      const detail = data.records[runId]?.[recordId];
      return detail ? jsonResponse(detail) : jsonResponse({ error: 'Evidence not found' }, 404);
    }

    if (resource === 'files') {
      const filePath = parsed.searchParams.get('path') || '';
      const file = data.files[runId]?.[filePath];
      if (!file) return jsonResponse({ error: 'File not found' }, 404);
      const identity = parsed.searchParams.get('identity');
      if (identity && file.identity !== identity) return jsonResponse({ error: 'Recorded file version is unavailable' }, 409);
      const offset = Number(parsed.searchParams.get('offset') ?? 0);
      const limit = Math.min(256 * 1024, Number(parsed.searchParams.get('limit') ?? 65536));
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
        return jsonResponse({ error: 'Invalid file range' }, 400);
      }
      const cached = new TextEncoder().encode(file.text || '');
      const { text, bytesRead } = utf8FilePage(cached.subarray(offset, offset + limit + 3), limit);
      const nextOffset = offset + bytesRead;
      return jsonResponse({
        ...file,
        text,
        offset,
        nextOffset,
        truncated: nextOffset < cached.length,
        previewLimited: !!file.truncated,
      });
    }

    return jsonResponse({ error: 'Evidence not found' }, 404);
  };

  const NativeEventSource = window.EventSource;
  window.EventSource = function DemoEventSource(url) {
    if (!String(url).includes('/api/runs/')) {
      return new NativeEventSource(url);
    }
    const stub = {
      readyState: 1,
      onopen: null,
      onerror: null,
      addEventListener() {},
      removeEventListener() {},
      close() {
        this.readyState = 2;
      },
    };
    setTimeout(() => {
      if (typeof stub.onopen === 'function') stub.onopen(new Event('open'));
      const badge = document.getElementById('live-state');
      if (badge) {
        badge.textContent = 'Static replay';
        badge.classList.add('connected');
      }
      const followBtn = document.getElementById('follow');
      if (followBtn) followBtn.hidden = true;
      postHeight();
    }, 40);
    return stub;
  };

  if (isEmbed) {
    document.addEventListener('DOMContentLoaded', () => {
      const toggle = document.getElementById('toggle-sidebar');
      const sidebar = document.getElementById('run-sidebar');
      if (toggle && sidebar && !sidebar.hidden) {
        toggle.click();
      }
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => postHeight()) : null;
      const runView = document.getElementById('run-view');
      const inspector = document.getElementById('inspector');
      if (ro && runView) ro.observe(runView);
      if (inspector) {
        const mo = new MutationObserver(() => postHeight());
        mo.observe(inspector, { attributes: true, attributeFilter: ['hidden'] });
      }
      setTimeout(postHeight, 120);
      setTimeout(postHeight, 350);
    });
  }
})();
