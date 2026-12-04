(() => {
  function utf8FilePage(bytes, limit) {
    let end = Math.min(bytes.length, limit);
    const continuation = (byte) => (byte & 0xc0) === 0x80;
    if (end < bytes.length && continuation(bytes[end])) {
      let start = end;
      while (start > Math.max(0, end - 3) && continuation(bytes[start])) start--;
      const lead = bytes[start];
      const width =
        lead >= 0xc2 && lead <= 0xdf
          ? 2
          : lead >= 0xe0 && lead <= 0xef
            ? 3
            : lead >= 0xf0 && lead <= 0xf4
              ? 4
              : 0;
      if (
        start < end &&
        start + width > end &&
        start + width <= bytes.length &&
        bytes.subarray(start + 1, start + width).every(continuation)
      ) {
        end = start || width;
      }
    }
    return {
      text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, end)),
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
  } else if (!requestedRun && !window.location.hash) {
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search + '#run=autoresearch-full',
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

  const nativeFetch = window.fetch.bind(window);
  let dataPromise = null;
  const remoteRegistry = new Map();
  const remoteCache = new Map();

  async function fetchJsonOptional(url) {
    try {
      const res = await nativeFetch(url, { mode: 'cors' });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  function loadData() {
    if (!dataPromise) {
      dataPromise = (async () => {
        const localRes = await nativeFetch('./demo-data.json');
        if (!localRes.ok) throw new Error('Failed to load Trace Viewer demo data (' + localRes.status + ')');
        const data = await localRes.json();

        const remoteCfg = await fetchJsonOptional('./remote-runs.json');
        const manifestUrl = params.get('manifest') || remoteCfg?.manifestUrl || '';
        if (manifestUrl) {
          const manifest = await fetchJsonOptional(manifestUrl);
          if (manifest && Array.isArray(manifest.runs)) {
            const extraRuns = [];
            for (const entry of manifest.runs) {
              if (!entry?.id || !entry?.baseUrl) continue;
              remoteRegistry.set(entry.id, entry);
              if (entry.runMeta) {
                extraRuns.push(entry.runMeta);
              }
            }
            if (extraRuns.length) {
              const existingIds = new Set(extraRuns.map((r) => r.id));
              data.runs = [...extraRuns, ...(data.runs || []).filter((r) => !existingIds.has(r.id))];
            }
          }
        }
        return data;
      })();
    }
    return dataPromise;
  }

  async function loadRemotePart(runId, partPath) {
    const entry = remoteRegistry.get(runId);
    if (!entry) return null;
    const key = runId + '::' + partPath;
    if (!remoteCache.has(key)) {
      const base = entry.baseUrl.replace(/\/+$/, '');
      remoteCache.set(key, fetchJsonOptional(base + '/' + partPath).then((part) => {
        if (part === null) remoteCache.delete(key);
        return part;
      }));
    }
    return remoteCache.get(key);
  }

  function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const LIFECYCLE_KINDS = new Set(['spawn', 'stop', 'event', 'runtime', 'session-archive', 'lifecycle']);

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
    const isRemote = remoteRegistry.has(runId);

    async function getSummary() {
      if (isRemote) return loadRemotePart(runId, 'summary.json');
      return data.summaries[runId];
    }

    async function requiredPart(path) {
      const part = await loadRemotePart(runId, path);
      if (part === null) throw new Error('Replay data unavailable: ' + path);
      return part;
    }

    async function eventIndex() {
      return requiredPart('events.json');
    }

    async function getEvents(index) {
      if (!isRemote) return data.events[runId] || [];
      if (Array.isArray(index)) return index;
      return (await Promise.all(index.parts.map(requiredPart))).flat();
    }

    async function getEvent(id, index) {
      if (Array.isArray(index)) return index.find(event => event.id === id);
      const match = /^e-(0|[1-9][0-9]*)$/.exec(id);
      if (!match || Number(match[1]) >= index.count) return undefined;
      const position = Number(match[1]);
      const part = await requiredPart(index.parts[Math.floor(position / index.batchSize)]);
      return part[position % index.batchSize];
    }

    if (!resource) {
      const summary = await getSummary();
      return summary ? jsonResponse(summary) : jsonResponse({ error: 'Run not found' }, 404);
    }

    if (resource === 'events') {
      const [index, summary] = await Promise.all([
        isRemote ? eventIndex() : data.events[runId] || [],
        getSummary(),
      ]);
      const agentId = parsed.searchParams.get('agentId') || '';
      const memberId = parsed.searchParams.get('memberId') || '';
      const attention = parsed.searchParams.get('attention') === '1';
      const type = parsed.searchParams.get('type') || '';
      const query = (parsed.searchParams.get('query') || '').trim().toLowerCase();
      if (query.length > 256) return jsonResponse({ error: 'query must contain at most 256 characters' }, 400);
      const cursor = Math.max(0, Number.parseInt(parsed.searchParams.get('cursor'), 10) || 0);
      const limit = Math.min(1000, Math.max(1, Number.parseInt(parsed.searchParams.get('limit'), 10) || 100));
      if (!Array.isArray(index) && !agentId && !memberId && !attention && !type && !query) {
        const end = Math.min(index.count, cursor + limit);
        const first = Math.floor(cursor / index.batchSize);
        const last = Math.ceil(end / index.batchSize);
        const parts = await Promise.all(index.parts.slice(first, last).map(requiredPart));
        const offset = cursor % index.batchSize;
        return jsonResponse({
          events: parts.flat().slice(offset, offset + limit), cursor: String(end),
          hasMore: end < index.count, total: index.count, runTotal: index.count,
        });
      }
      const researchOnly = summary?.replay && (type === 'research' || type === 'peer.review');
      const all = researchOnly ? await requiredPart('research-index.json') : await getEvents(index);
      const filtered = all.filter((ev) => {
        if (agentId && ev.agentId !== agentId) return false;
        if (attention && !/fail|error|unknown|reject|interrupt|abort/i.test(ev.status)) return false;
        if (type) {
          if (type === 'lifecycle') {
            if (!LIFECYCLE_KINDS.has(ev.kind) && !LIFECYCLE_KINDS.has(ev.type)) return false;
          } else if (ev.kind !== type && ev.type !== type && ev.operation !== type) {
            return false;
          }
        }
        const agent = summary?.agents?.find((item) => item.id === ev.agentId);
        if (memberId && agent?.memberId !== memberId) return false;
        return [
          ev.label,
          ev.kind,
          ev.type,
          ev.agentId,
          agent?.label,
          agent?.profile,
          ev.requestId,
          ev.inputId,
          ev.operationId,
          ev.service && ev.service + '.' + (ev.operation || ''),
          ev.toolName,
          ev.model, ev.candidate, ev.sha256, ev.basedOn, ev.basedOnSha256,
        ]
          .map((value) => (typeof value === 'string' ? value.slice(0, 256) : ''))
          .join(' ')
          .toLowerCase()
          .includes(query);
      });
      const slice = filtered.slice(cursor, cursor + limit);
      const nextCursor = cursor + slice.length;
      return jsonResponse({
        events: slice,
        cursor: String(nextCursor),
        hasMore: nextCursor < filtered.length,
        total: filtered.length,
        runTotal: Array.isArray(index) ? all.length : index.count,
      });
    }

    if (resource === 'timeline') {
      const summary = await getSummary();
      if (!summary) return jsonResponse({ error: 'Run not found' }, 404);
      const start = (item) => Date.parse(item.time || item.startedAt);
      const getEnd = (item) => Object.hasOwn(item, 'time')
        ? start(item)
        : Date.parse(item.endedAt || summary.latestAt) || start(item);
      const compare = (a, b) => start(a) - start(b) || a.id.localeCompare(b.id);
      const buildProfile = (items, pFrom, pTo, bucketCount = 140) => {
        if (!items.length) return null;
        const minT = pFrom !== undefined ? pFrom : Math.min(...items.map(start));
        const maxT = pTo !== undefined ? pTo : Math.max(...items.map(getEnd));
        const span = Math.max(1, maxT - minT);
        const count = Math.max(24, Math.min(240, bucketCount));
        const bucketMs = span / count;
        const isErr = (s) => typeof s === 'string' && /fail|error|unknown|reject|interrupt|abort|timeout|timed.out/i.test(s);
        const isMilestone = (item) =>
          isErr(item.status) ||
          (item.kind === 'research' && /^(?:team\.ready|candidate\.|train\.|final\.|run\.cleanup)/.test(item.operation ?? item.label ?? ''));
        const grid = new Map();
        const rawTools = new Map();
        const landmarks = [];
        let foldedCount = 0;
        for (const item of items) {
          if (item.kind === 'execution') continue;
          const s = start(item), e = Math.max(s, getEnd(item));
          if (e < minT || s > maxT) continue;
          const isTool = item.kind === 'tool';
          const folded = isTool && Boolean(item.foldedByService);
          const bStart = Math.max(0, Math.min(count - 1, Math.floor((s - minT) / bucketMs)));
          const bEnd = Math.max(bStart, Math.min(count - 1, Math.floor((e - minT) / bucketMs)));
          const tracks = [];
          if (isTool) {
            if (!rawTools.has(item.agentId)) rawTools.set(item.agentId, new Map());
            tracks.push(rawTools.get(item.agentId));
          }
          if (folded) foldedCount++;
          else {
            if (!grid.has(item.agentId)) grid.set(item.agentId, new Map());
            const agMap = grid.get(item.agentId);
            if (!agMap.has(item.kind)) agMap.set(item.kind, new Map());
            tracks.push(agMap.get(item.kind));
          }
          const err = isErr(item.status) ? 1 : 0;
          const tokens = Number(item.usage?.inputTokens || 0) + Number(item.usage?.outputTokens || 0);
          for (let b = bStart; b <= bEnd; b++) {
            const bLo = minT + b * bucketMs;
            const bHi = bLo + bucketMs;
            const overlap = Object.hasOwn(item, 'time') ? 0 : Math.max(0, Math.min(e, bHi) - Math.max(s, bLo));
            for (const track of tracks) {
              let cell = track.get(b);
              if (!cell) { cell = [b, 0, 0, 0, 0]; track.set(b, cell); }
              if (b === bStart) {
                cell[1] += 1;
                cell[3] += err;
                cell[4] += tokens;
              }
              cell[2] += Math.round(overlap);
            }
          }
          if (isMilestone(item) && landmarks.length < 250) landmarks.push(item);
        }
        const series = {};
        const sortedBuckets = cells => [...cells.values()].sort((a, b) => a[0] - b[0]);
        for (const [agId, agMap] of grid) {
          series[agId] = {};
          for (const [k, kMap] of agMap) series[agId][k] = sortedBuckets(kMap);
        }
        const rawToolSeries = Object.fromEntries([...rawTools].map(([id, cells]) => [id, sortedBuckets(cells)]));
        return { from: minT, to: maxT, bucketCount: count, bucketMs: Math.round(bucketMs), totalEntries: items.length,
          foldedCount, series, rawToolSeries, landmarks };
      };
      let from = parsed.searchParams.has('from') ? Number(parsed.searchParams.get('from')) : undefined;
      let to = parsed.searchParams.has('to') ? Number(parsed.searchParams.get('to')) : undefined;
      const agentId = parsed.searchParams.get('agentId');
      const focus = parsed.searchParams.get('focus');
      let focusedEvent;
      if (focus) {
        const index = isRemote ? await eventIndex() : data.events[runId] || [];
        focusedEvent = await getEvent(focus, index);
        if (!focusedEvent) return jsonResponse({ error: 'Record was not found' }, 404);
        if (from === undefined && to === undefined && Number.isFinite(start(focusedEvent))) {
          from = start(focusedEvent) - 10000;
          to = (Date.parse(focusedEvent.endedAt) || start(focusedEvent)) + 20000;
        }
      }
      const overview = summary.replay && !focus && !agentId &&
        (from ?? -Infinity) <= Date.parse(summary.startedAt) &&
        (to ?? Infinity) >= Date.parse(summary.latestAt);
      if (overview && summary.replay.timelineParts.length && !summary.timelineProfile?.rawToolSeries) {
        const parts = await Promise.all(summary.replay.timelineParts.map(part => requiredPart(part.path)));
        const items = parts.flat().filter(item => Number.isFinite(start(item))).sort(compare);
        summary.timelineProfile = buildProfile(items, Date.parse(summary.startedAt), Date.parse(summary.latestAt));
      }
      let entries = [...(summary.spans || []), ...(summary.points || [])];
      if (summary.replay && !overview) {
        const parts = summary.replay.timelineParts.filter(part =>
          part.to >= (from ?? -Infinity) && part.from <= (to ?? Infinity));
        entries = (await Promise.all(parts.map(part => requiredPart(part.path)))).flat();
      }
      let focusedEntry;
      if (focusedEvent) {
        focusedEntry = entries.find(item => item.evidenceIds?.includes(focus));
        if (!focusedEntry && Number.isFinite(start(focusedEvent))) {
          focusedEntry = { ...focusedEvent, time: focusedEvent.time, evidenceIds: [focus] };
          entries.push(focusedEntry);
        }
        if (focusedEntry && from === undefined && to === undefined) {
          from = start(focusedEntry) - 10000;
          to = (Date.parse(focusedEntry.endedAt) || start(focusedEntry)) + 20000;
        }
      }
      const matches = entries
        .filter((item) => {
          const end = Object.hasOwn(item, 'time')
            ? start(item)
            : Date.parse(item.endedAt || summary.latestAt) || start(item);
          return (
            Number.isFinite(start(item)) &&
            (!agentId || item.agentId === agentId) &&
            (from === undefined || end >= from) &&
            (to === undefined || start(item) <= to)
          );
        })
        .sort(compare);
      const truncated = matches.length > 1000;
      const selected = matches.slice(-1000);
      if (focusedEntry && matches.includes(focusedEntry) && !selected.includes(focusedEntry)) {
        selected[0] = focusedEntry;
        selected.sort(compare);
      }
      const profile = overview && summary.timelineProfile
        ? summary.timelineProfile
        : truncated
          ? buildProfile(matches, from, to, 140)
          : null;
      return jsonResponse({
        spans: selected.filter((item) => !Object.hasOwn(item, 'time')),
        points: selected.filter((item) => Object.hasOwn(item, 'time')),
        total: overview ? summary.timelineTotal : matches.length,
        overview: Boolean(overview),
        truncated,
        limit: 1000,
        ...(profile ? { profile } : {}),
        from,
        to,
        ...(focusedEvent
          ? {
              focus: {
                recordId: focus,
                agentId: focusedEvent.agentId,
                time: Number.isFinite(Date.parse(focusedEvent.time)) ? Date.parse(focusedEvent.time) : null,
              },
            }
          : {}),
      });
    }

    if (resource === 'records' && encodedRecord) {
      const recordId = decodeURIComponent(encodedRecord);
      let detail;
      if (isRemote) {
        const summary = await getSummary();
        if (summary?.replay) {
          const index = await eventIndex();
          const event = await getEvent(recordId, index);
          if (!event) return jsonResponse({ error: 'Evidence not found' }, 404);
          const part = Math.floor(Number(recordId.slice(2)) / index.batchSize);
          const ledger = event.kind === 'service' || event.kind === 'research'
            ? await requiredPart('records/' + part + '.json')
            : event.kind === 'model' ? await loadRemotePart(runId, 'records/' + part + '.json') : null;
          detail = { event, ...ledger?.[recordId] };
          if (event.kind === 'research') {
            const versions = new Set([event.sha256, event.basedOnSha256].filter(Boolean));
            const research = versions.size ? await requiredPart('research-index.json') : [];
            const related = research.filter(item => item.id !== recordId &&
              (versions.has(item.sha256) || versions.has(item.basedOnSha256)));
            related.sort((a, b) => {
              const priority = (item) => /^(?:candidate|train|final)\./.test(item.operation) ? 0 : 1;
              return priority(a) - priority(b) || String(a.time).localeCompare(String(b.time));
            });
            detail.research = { files: detail.files || [], related: related.slice(0, 30), relatedTotal: related.length };
          }
          return jsonResponse(detail);
        }
        detail = await loadRemotePart(runId, 'records/' + encodeURIComponent(recordId) + '.json');
        if (!detail) {
          const allRecords = await loadRemotePart(runId, 'records.json');
          detail = allRecords?.[recordId];
        }
      } else {
        detail = data.records[runId]?.[recordId];
      }
      return detail ? jsonResponse(detail) : jsonResponse({ error: 'Evidence not found' }, 404);
    }

    if (resource === 'files') {
      const filePath = parsed.searchParams.get('path') || '';
      let file;
      if (isRemote) {
        const allFiles = await loadRemotePart(runId, 'files.json');
        file = allFiles?.[filePath];
      } else {
        file = data.files[runId]?.[filePath];
      }
      if (!file) return jsonResponse({ error: 'File not found' }, 404);
      const identity = parsed.searchParams.get('identity');
      if (identity && file.identity !== identity) {
        return jsonResponse({ error: 'Recorded file version is unavailable' }, 409);
      }
      const offset = Number(parsed.searchParams.get('offset') ?? 0);
      const limit = Math.min(256 * 1024, Number(parsed.searchParams.get('limit') ?? 65536));
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
        return jsonResponse({ error: 'Invalid file range' }, 400);
      }
      let cached;
      if (isRemote && file.asset) {
        const entry = remoteRegistry.get(runId);
        const key = runId + '::' + file.asset;
        if (!remoteCache.has(key)) {
          const base = entry.baseUrl.replace(/\/+$/, '');
          remoteCache.set(key, nativeFetch(base + '/' + file.asset).then(async response => {
            if (!response.ok) throw new Error('Replay artifact unavailable');
            const bytes = await response.arrayBuffer();
            const hash = await crypto.subtle.digest('SHA-256', bytes);
            const identity = 'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
            if (identity !== file.identity) throw new Error('Replay artifact checksum mismatch');
            return new Uint8Array(bytes);
          }).catch(error => {
            remoteCache.delete(key);
            throw error;
          }));
        }
        cached = await remoteCache.get(key);
      } else {
        cached = new TextEncoder().encode(file.text || '');
      }
      const { asset, ...metadata } = file;
      const { text, bytesRead } = utf8FilePage(cached.subarray(offset, offset + limit + 3), limit);
      const nextOffset = offset + bytesRead;
      return jsonResponse({
        ...metadata,
        text,
        offset,
        nextOffset,
        truncated: nextOffset < cached.length,
        previewLimited: !!file.truncated,
        identityVerified: Boolean(isRemote && file.asset),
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
        badge.textContent = 'Recorded replay';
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
