const $ = (selector) => document.querySelector(selector);
const SVG_NS = "http://www.w3.org/2000/svg";

const REPLAYS = {
  "p-limit-handoff": {
    title: "Subagent Delegation · Codebase Review",
    category: "Multi-agent handoff",
    description: "A lead agent splits an audit of the p-limit repo across two subagents (public API & scheduler) and merges their findings into a report.",
    facts: ["3 agents", "5m 16s", "Subagent handoff"],
    roles: { "/root": "Lead", "/root/public_api": "API subagent", "/root/scheduler_tests": "Scheduler subagent" },
    result: "The lead agent combined the API and scheduler subagent findings into a source-backed handoff report.",
  },
  "autoresearch-full": {
    title: "AutoResearch · 4-Peer Optimization",
    category: "Long-horizon swarm",
    description: "Four peer agents iteratively propose patches, review each other’s code, run training evals, and send the best candidate to an independent judge.",
    facts: ["4 peers", "60m 35s", "Strict pass"],
    result: "Candidate 8 passed the independent final evaluation. Follow its parent patch and peer reviews from the timeline.",
  },
  "release-notes": {
    title: "Simple Delegation · Release Check",
    category: "Minimal example",
    description: "A short 2-agent example where a lead agent delegates a release-note check to a single subagent.",
    facts: ["2 agents", "Sample fixture"],
    roles: { "/root": "Lead", "/root/check-notes": "Notes subagent" },
  },
};

const ACTION_LABELS = {
  agent_start: "Agent started",
  agent_stop: "Agent stopped",
  spawn_agent: "Start a teammate",
  send_message: "Send a message",
  list_agents: "Check teammate status",
  wait_agent: "Wait for a teammate",
  followup_task: "Request a follow-up",
  spawn: "Start an agent",
  "peer.read-patch": "Read a candidate patch",
  "peer.review": "Review a candidate",
  "peer.review-notice": "Notify a reviewer",
  "peer.finding": "Publish a finding",
  "peer.ready": "Peer ready",
  "team.ready": "Research team ready",
  "candidate.built-on": "Build on an earlier patch",
  "candidate.queued": "Queue a candidate",
  "candidate.best": "Set a new best candidate",
  "train.admitted": "Admit a training evaluation",
  "train.started": "Start a training evaluation",
  "train.returned": "Training score returned",
  "final.selected": "Select the finalist",
  "final.returned": "Independent final result",
  "run.cleanup": "Clean up runtime and evaluator",
};

const AGENT_COLORS = [
  "var(--accent)",
  "var(--teal)",
  "var(--purple)",
  "var(--amber)",
];

const TRACK_DEFS = [
  { key: "input", label: "Input", color: "var(--accent)" },
  { key: "model", label: "Model", color: "var(--purple)" },
  { key: "tool", label: "Tools", color: "var(--amber)" },
  { key: "service", label: "Service", color: "var(--teal)" },
  { key: "research", label: "Research", color: "var(--teal)" },
];

const state = {
  runs: [],
  run: null,
  rawTimelineItems: [],
  timelineItems: [],
  foldedCount: 0,
  rawTracks: false,
  domainStart: 0,
  domainEnd: 1000,
  winStart: 0,
  winEnd: 1000,
  scale: "duration", // "duration" | "sequence"
  agentFilter: "",
  memberFilter: "",
  memberView: "members",
  inspection: null,
  restoring: false,
  trackFilter: "all",
  timelineSearch: "",
  timelinePage: null,
  timelineFocus: null,
  timelineGeneration: 0,
  searchGeneration: 0,
  searchPage: null,
  searchCursor: 0,
  searchHistory: [],
  showSpawn: true,
  trajLimit: 60,
  events: [],
  cursor: 0,
  nextCursor: 0,
  history: [],
  hasMore: false,
  total: 0,
  runTotal: 0,
  view: "timeline",
  selected: null,
  hovered: null,
  inspectorMode: "struct",
  lastDetail: null,
  follow: true,
  stream: null,
  generation: 0,
  inspectorGeneration: 0,
  pageGeneration: 0,
  sidebarOpen: true,
  root: null,
  rootStatus: null,
};

let mmBuiltKey = "";
let mmWidth = 0;
let rafPending = false;
let trajDebounce = null;
let swimlaneDragged = false;
let timelineLoadTimer = null;
let timelineSearchTimer = null;
let eventSearchTimer = null;
let runListTimer = null;
let runListRequest = null;
let pageActive = true;
let runListSignature = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className, onClick) {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function readableName(value, fallback) {
  if (typeof value !== "string" || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value)) return fallback;
  const label = value.split("/").filter(Boolean).at(-1)?.replace(/[_-]/g, " ");
  return label ? label[0].toUpperCase() + label.slice(1) : fallback;
}

function replayInfo(run) {
  return run ? REPLAYS[run.id] : undefined;
}

function runTitle(run) {
  return replayInfo(run)?.title ?? readableName(run.label, "Recorded run");
}

function agentName(agent) {
  const label = replayInfo(state.run)?.roles?.[agent.label];
  if (label) return label;
  const index = state.run.agents?.findIndex(item => item.id === agent.id) ?? -1;
  return readableName(agent.label, index >= 0 ? `Agent ${index + 1}` : "Agent");
}

function actionTitle(event) {
  const key = event.label ?? event.type ?? event.kind;
  const operation = typeof key === "string" && key.startsWith("collaboration.") ? key.split(".").at(-1) : key;
  return ACTION_LABELS[operation] ?? readableName(key, "Recorded action");
}

function fileTitle(file) {
  if (file.path === "report.md") return "Handoff report";
  if (file.path === "run-result.json") return "Research result";
  if (file.path === "research-events.jsonl") return "Research and peer reviews";
  if (file.path === "service-calls.jsonl") return "Service call log";
  if (file.path.endsWith(".patch")) return file.label === "Winning patch" ? "Winning patch · candidate 8" : readableName(file.label, file.path);
  return file.label || file.path.split("/").at(-1);
}

function dateValue(value) {
  if (typeof value === "number") return value;
  return value ? Date.parse(value) : NaN;
}

function clock(value) {
  const time = dateValue(value);
  return Number.isFinite(time)
    ? new Date(time).toISOString().slice(11, 23)
    : "No time";
}

function duration(value) {
  if (!Number.isFinite(value)) return "Unknown";
  if (value < 1) return "<1 ms";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60000) return `${(value / 1000).toFixed(2)}s`;
  return `${Math.floor(value / 60000)}m ${Math.floor((value % 60000) / 1000)}s`;
}

function formatRel(ms) {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function pretty(value) {
  if (value === undefined || value === null) return "Not recorded";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function statusLabel(value) {
  if (value === undefined || value === null) return "Unknown";
  if (typeof value === "object")
    return String(value.status ?? value.state ?? value.result ?? "Recorded");
  return String(value);
}

function isErrorStatus(value) {
  return /fail|error|reject|interrupt|abort/i.test(statusLabel(value));
}

function statusClass(value) {
  const text = statusLabel(value).toLowerCase();
  if (/fail|error|rejected|interrupted|aborted/.test(text)) return "bad";
  if (/pending|unknown|gap|incomplete|open/.test(text)) return "warning";
  if (/closed|complete|clean|success|pass|settled|returned|recorded/.test(text))
    return "good";
  return "";
}

function showError(error) {
  $("#error").hidden = false;
  $("#error").textContent = error.message ?? String(error);
}

async function api(path) {
  const response = await fetch(path, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      message = body.error?.message ?? body.error ?? message;
    } catch {
      /* Keep HTTP status for non-JSON errors. */
    }
    throw new Error(message);
  }
  return response.json();
}

function runPath(suffix = "") {
  return `/api/runs/${encodeURIComponent(state.run.id)}${suffix}`;
}

function agentLabel(id) {
  const agent = state.run?.agents?.find((item) => item.id === id);
  return agent ? agentName(agent) : "Run";
}

function agentColor(id) {
  const index = (state.run?.agents ?? []).findIndex((item) => item.id === id);
  return AGENT_COLORS[Math.max(0, index) % AGENT_COLORS.length];
}

// Search text stays in this browser's history entry, never in a shared address.
function navigationParameters() {
  const params = new URLSearchParams(location.hash.slice(1));
  const legacy = params.has("search") || params.has("query");
  const legacySearch = params.get("search") ?? "";
  const legacyQuery = params.get("query") ?? "";
  const stored = window.history?.state?.traceNavigation;
  const previousHash = location.hash;
  params.delete("search");
  params.delete("query");
  const hash = `#${params}`;
  const search = legacy
    ? legacySearch
    : stored?.hash === previousHash ? stored.search ?? "" : "";
  const query = legacy
    ? legacyQuery
    : stored?.hash === previousHash ? stored.query ?? "" : "";
  if (legacy) {
    window.history.replaceState({ ...window.history.state,
      traceNavigation: { hash, search: search.slice(0, 256), query: query.slice(0, 256) } }, "", hash);
  }
  params.set("search", search.slice(0, 256));
  params.set("query", query.slice(0, 256));
  return params;
}

function navigationKey(hash, search, query) {
  return JSON.stringify([hash, search, query]);
}

function saveNavigation(replace = false) {
  navigationParameters(); // Scrub legacy addresses even while a Run is loading.
  if (!state.run || state.restoring || !window.history) return;
  const reportOnly = state.run.kind === "harness";
  const params = new URLSearchParams(reportOnly
    ? { run: state.run.id, view: "artifacts" }
    : { run: state.run.id, view: state.view, scale: state.scale, memberView: state.memberView });
  const fields = reportOnly ? {} : { member: state.memberFilter, agent: state.agentFilter, track: state.trackFilter,
    eventAgent: $("#agent-filter").value, type: $("#type-filter").value,
    attention: $("#attention-filter").checked ? "1" : "" };
  for (const [key, value] of Object.entries(fields)) if (value) params.set(key, value);
  if (!reportOnly) {
    params.set("from", String(Math.round(state.domainStart + state.winStart)));
    params.set("to", String(Math.round(state.domainStart + state.winEnd)));
  }
  if (state.inspection) {
    params.set("selection", state.inspection.kind);
    params.set("key", state.inspection.key);
    if (state.inspection.identity) params.set("identity", state.inspection.identity);
  }
  const hash = `#${params}`;
  const search = state.timelineSearch.slice(0, 256);
  const query = $("#event-search").value.slice(0, 256);
  const stored = window.history.state?.traceNavigation;
  if (hash !== location.hash || stored?.hash !== hash || stored.search !== search || stored.query !== query) {
    const method = replace || (hash === location.hash && stored?.hash !== hash) ? "replaceState" : "pushState";
    window.history[method]({ ...window.history.state, traceNavigation: { hash, search, query } }, "", hash);
  }
  state.navigationKey = navigationKey(hash, search, query);
}

async function applyNavigation(params, generation) {
  if (state.run.kind === "harness") {
    switchView("artifacts");
    if (params.get("selection") === "file" && params.get("key")) {
      await inspectFile(params.get("key"), 0, false, params.get("identity"));
    }
    return;
  }
  state.memberView = params.get("memberView") === "instances" ? "instances" : "members";
  state.memberFilter = (state.run.members ?? []).some(member => member.id === params.get("member")) ? params.get("member") : "";
  state.agentFilter = params.get("agent") ?? "";
  state.trackFilter = params.get("track") ?? "all";
  state.scale = params.get("scale") === "sequence" ? "sequence" : "duration";
  state.timelineSearch = (params.get("search") ?? "").slice(0, 256);
  $("#timeline-search").value = state.timelineSearch;
  $("#agent-filter").value = params.get("eventAgent") ?? "";
  $("#type-filter").value = params.get("type") ?? "";
  $("#event-search").value = (params.get("query") ?? "").slice(0, 256);
  $("#attention-filter").checked = params.get("attention") === "1";
  const from = Number(params.get("from")), to = Number(params.get("to"));
  if (params.has("from") && params.has("to") && Number.isSafeInteger(from) && Number.isSafeInteger(to) && to >= from) {
    state.winStart = Math.max(0, from - state.domainStart);
    state.winEnd = Math.max(state.winStart + 1, to - state.domainStart);
  }
  await loadTimelineWindow();
  if (generation !== state.generation) return;
  if (!state.run.replay || params.get("view") === "events") await loadPage(0);
  if (generation !== state.generation) return;
  if (state.timelineSearch) await loadTimelineSearch(0);
  if (generation !== state.generation) return;
  switchView(["events", "collaboration", "artifacts"].includes(params.get("view")) ? params.get("view") : "timeline");
  renderSummary();
  const kind = params.get("selection"), key = params.get("key");
  if (kind === "record" && key) await inspectRecord(key, params.get("identity"));
  if (kind === "file" && key) await inspectFile(key, 0, false, params.get("identity"));
  if (kind === "relation" && key) {
    const relation = state.run.relations.find(relation => relation.id === key);
    if (relation) await inspectRelation(relation);
    else showError(new Error("The linked relationship is unavailable"));
  }
  if (kind === "agent" && key) {
    const agent = state.run.agents.find(agent => agent.id === key);
    if (agent) inspectAgent(agent);
    else showError(new Error("The linked instance is unavailable"));
  }
}

async function restoreNavigation() {
  const params = navigationParameters();
  const key = navigationKey(location.hash, params.get("search"), params.get("query"));
  if (!params.get("run") || state.navigationKey === key) return;
  state.navigationKey = key;
  try { await openRun(params.get("run"), params); }
  catch (error) { showError(error); }
}

// ============================================================================
// RUN LIST & LOADING
// ============================================================================
function stopRunListPolling() {
  clearTimeout(runListTimer);
  runListTimer = null;
}

function scheduleRunListPolling() {
  stopRunListPolling();
  if (!pageActive || document.visibilityState === "hidden") return;
  runListTimer = setTimeout(() => {
    runListTimer = null;
    loadRuns();
  }, 2000);
  // The same browser script runs in the Node client tests; its idle timer must
  // not keep a completed test process alive. Browser timers have no unref.
  runListTimer?.unref?.();
}

function renderRunRoot() {
  const root = $("#run-root");
  if (root) {
    root.hidden = !state.root;
    root.textContent = state.root ?? "";
    root.title = state.root ?? "";
  }
  const help = $("#empty-help");
  help.hidden = state.runs.length > 0;
  if (!help.hidden) {
    help.textContent = state.rootStatus === "missing"
      ? "The Run directory does not exist yet. Waiting for the first saved Run."
      : "No Runs found in the configured root. Waiting for saved Run records.";
  }
}

async function refreshHarnessReport() {
  if (state.run?.kind !== "harness" || state.restoring) return;
  const generation = state.generation;
  const id = state.run.id;
  const run = await api(runPath());
  if (generation !== state.generation || state.run?.id !== id || state.run.kind !== "harness") return;
  if (JSON.stringify(run) !== JSON.stringify(state.run)) {
    state.run = run;
    const focusedFile = document.activeElement?.dataset?.filePath;
    const focusedAction = document.activeElement?.dataset?.reportAction;
    renderSummary();
    if (focusedAction) {
      for (const action of document.querySelectorAll("[data-report-action]")) {
        if (action.dataset.reportAction === focusedAction) action.focus({ preventScroll: true });
      }
    } else if (focusedFile) {
      for (const row of $("#files").children) {
        if (row.dataset.filePath === focusedFile) row.focus({ preventScroll: true });
      }
    }
  }
}

function loadRuns() {
  // Manual refresh, visibility changes and the timer share the same request.
  if (runListRequest) return runListRequest;
  stopRunListPolling();
  runListRequest = (async () => {
    navigationParameters(); // Remove legacy search text before the first request.
    const result = await api("/api/runs");
    state.runs = result.runs ?? result;
    if (typeof result.root === "string") state.root = result.root;
    state.rootStatus = result.rootStatus ?? null;
    const signature = JSON.stringify(state.runs);
    if (signature !== runListSignature) {
      renderRuns();
      runListSignature = signature;
    }
    renderRunRoot();
    const navigation = navigationParameters();
    const requested = navigation.get("run");
    if (!state.run && !state.restoring) {
      // A saved Harness link remains addressable after the list deduplicates it
      // with its Runtime. The backend validates that explicit identity.
      if (requested) await openRun(requested, navigation);
      else if (state.runs.length === 1) await openRun(state.runs[0].id);
    } else await refreshHarnessReport();
    if ($("#run-list-error")) $("#run-list-error").hidden = true;
  })().catch(error => {
    const banner = $("#run-list-error");
    if (banner) {
      banner.hidden = false;
      banner.textContent = `Could not refresh Runs: ${error.message ?? String(error)}`;
    } else showError(error);
  }).finally(() => {
    runListRequest = null;
    scheduleRunListPolling();
  });
  return runListRequest;
}

function renderRuns() {
  const query = $("#run-search").value.trim().toLowerCase();
  const runs = state.runs.filter((run) =>
    `${runTitle(run)} ${replayInfo(run)?.description ?? ""} ${run.id}`
      .toLowerCase()
      .includes(query),
  ).sort((a, b) => Number(a.id === "release-notes") - Number(b.id === "release-notes"));
  $("#run-count").textContent = `RUNS (${runs.length})`;
  const container = $("#runs");
  const scrollTop = container.scrollTop;
  const focusedId = document.activeElement?.dataset?.runId;
  let focusedCard;
  container.replaceChildren();
  for (const run of runs) {
    const card = button(
      "",
      `run-card${state.run?.id === run.id ? " selected" : ""}`,
      () => openRun(run.id).catch(showError),
    );
    card.dataset.runId = run.id;
    if (run.id === focusedId) focusedCard = card;
    card.setAttribute(
      "aria-current",
      state.run?.id === run.id ? "page" : "false",
    );
    const info = replayInfo(run);
    card.append(
      element("span", "run-card-top", info?.category ?? "Recorded run"),
      element("span", "run-card-title", runTitle(run)),
      element("span", "run-card-meta", info?.facts?.slice(0, 2).join(" · ") ??
        `${run.agentCount ?? 0} agents`),
    );
    $("#runs").append(card);
  }
  if (!runs.length) {
    $("#runs").append(element("p", "empty-state", "No matching replays."));
  }
  const featured = $("#featured-replays");
  if (featured) {
    featured.replaceChildren();
    for (const id of ["p-limit-handoff", "autoresearch-full"]) {
      if (!state.runs.some(run => run.id === id)) continue;
      const info = REPLAYS[id];
      const card = button("", "featured-replay", () => openRun(id).catch(showError));
      card.append(
        element("span", "replay-category", info.category),
        element("span", "featured-title", info.title),
        element("span", "featured-description", info.description),
        element("span", "replay-facts", info.facts.join(" · ")),
        element("span", "replay-action", "Open replay →"),
      );
      featured.append(card);
    }
  }
  focusedCard?.focus({ preventScroll: true });
  container.scrollTop = scrollTop;
}

async function openRun(id, navigation) {
  state.restoring = true;
  const generation = ++state.generation;
  ++state.inspectorGeneration;
  ++state.pageGeneration;
  ++state.timelineGeneration;
  ++state.searchGeneration;
  clearTimeout(timelineLoadTimer);
  clearTimeout(timelineSearchTimer);
  clearTimeout(eventSearchTimer);
  state.stream?.close();
  state.stream = null;
  const runView = $("#run-view");
  runView.inert = true;
  let restored = false;
  try {
    const run = await api(`/api/runs/${encodeURIComponent(id)}`);
    if (generation !== state.generation) return;
    state.run = run;
    const diag = $("#run-diagnostics");
    if (diag) diag.open = false;
    if (window.matchMedia("(max-width: 900px)").matches) {
      state.sidebarOpen = false;
      $("#run-sidebar").hidden = true;
    }
    state.cursor = 0;
    state.events = [];
    state.runTotal = run.replay?.eventCount ?? 0;
    state.history = [];
    state.selected = null;
    state.hovered = null;
    state.agentFilter = "";
    state.memberFilter = "";
    state.memberView = "members";
    state.inspection = null;
    state.trackFilter = "all";
    state.timelineSearch = "";
    state.timelinePage = null;
    state.timelineFocus = null;
    state.searchPage = null;
    state.searchCursor = 0;
    state.searchHistory = [];
    state.trajLimit = 60;
    state.lastDetail = null;
    mmBuiltKey = "";
    $("#inspector").hidden = true;
    $("#welcome").hidden = true;
    $("#run-view").hidden = false;
    $("#error").hidden = true;

    $("#agent-filter").value = "";
    $("#type-filter").value = "";
    $("#event-search").value = "";
    $("#attention-filter").checked = false;
    $("#timeline-search").value = "";
    if (run.kind === "harness") {
      switchView("artifacts");
      renderSummary();
      renderRuns();
      if (navigation) await applyNavigation(navigation, generation);
    } else {
      renderTimelineSearch();
      rebuildTimelineModel(true);
      renderSummary();
      renderRuns();
      if (navigation) await applyNavigation(navigation, generation);
      else if (run.replay) switchView("timeline");
      else await loadPage(0);
    }
    if (generation !== state.generation) return;
    restored = true;
    if (run.kind !== "harness") connectLive(run.cursor ?? 0);
  } catch (error) {
    if (generation === state.generation) throw error;
  } finally {
    if (generation === state.generation) {
      state.restoring = false;
      runView.inert = false;
    }
  }
  if (restored && !navigation && generation === state.generation) saveNavigation();
}

// ============================================================================
// TIMELINE DATA MODEL (100% Real-Time Spans + Point Observations)
// ============================================================================
function dedupeTimelineItems(items) {
  if (state.rawTracks || !items.length) {
    return { items, folded: 0 };
  }
  const byAgent = new Map();
  for (const it of items) {
    if (it.kind !== "service" && it.kind !== "research") continue;
    if (!byAgent.has(it.agentId)) byAgent.set(it.agentId, { service: [], research: [] });
    if (it.kind === "service") byAgent.get(it.agentId).service.push([it.startedAt, it.endedAt]);
    else byAgent.get(it.agentId).research.push(it.startedAt);
  }
  const out = [];
  let folded = 0;
  for (const it of items) {
    const g = byAgent.get(it.agentId);
    if (g && it.kind === "tool") {
      // Hide tool wrapper when it encloses a service call on the same agent (default shows service).
      const wrapsService = g.service.some(([ss, se]) => ss >= it.startedAt - 250 && se <= it.endedAt + 250);
      if (wrapsService) {
        folded++;
        continue;
      }
    }
    if (g && it.kind === "service") {
      // Hide duplicate service call when promoted to a coinciding research domain event.
      const promotedResearch = g.research.some((rt) => rt >= it.startedAt - 250 && rt <= it.endedAt + 250);
      if (promotedResearch) {
        folded++;
        continue;
      }
    }
    out.push(it);
  }
  return { items: out, folded };
}

function applyTimelineDedupe() {
  const { items, folded } = dedupeTimelineItems(state.rawTimelineItems);
  state.timelineItems = items;
  state.foldedCount = folded;
}

function compactTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function rebuildTimelineModel(resetWindow = false) {
  const run = state.run;
  if (!run) return;
  const timeline = state.timelinePage ?? run;
  const items = [];
  for (const span of timeline.spans ?? []) {
    if (span.kind === "execution") continue;
    const s = dateValue(span.startedAt);
    if (!Number.isFinite(s)) continue;
    const e = Number.isFinite(dateValue(span.endedAt))
      ? Math.max(s, dateValue(span.endedAt))
      : s;
    const isModel = span.kind === "model";
    let detail = span.detail ?? "";
    let label = actionTitle(span);
    if (isModel) {
      const hasTok = span.usage && (span.usage.inputTokens || span.usage.outputTokens);
      const tokShort = hasTok
        ? `${compactTokens(span.usage.inputTokens)}/${compactTokens(span.usage.outputTokens)} tok`
        : "";
      const tokFull = hasTok
        ? `${span.usage.inputTokens.toLocaleString()} in / ${span.usage.outputTokens.toLocaleString()} out tok`
        : "";
      const durText = e > s ? duration(e - s) : "";
      const modelName = span.model || "Model";
      label = [modelName, durText, tokShort].filter(Boolean).join(" · ");
      detail = [tokFull, span.model, span.status !== "completed" ? span.status : ""]
        .filter(Boolean)
        .join(" · ");
    } else if (!detail) {
      detail = statusLabel(span.status);
    }
    items.push({
      id: span.id,
      evidenceId: span.evidenceIds?.[0] ?? span.id,
      evidenceIds: span.evidenceIds ?? [span.id],
      agentId: span.agentId,
      kind: span.kind,
      label,
      startedAt: s,
      endedAt: e,
      isPoint: !Number.isFinite(dateValue(span.endedAt)),
      status: statusLabel(span.status),
      isError: isErrorStatus(span.status),
      detail,
      usage: span.usage,
    });
  }
  for (const pt of timeline.points ?? []) {
    const t = dateValue(pt.time);
    if (!Number.isFinite(t)) continue;
    items.push({
      id: pt.id,
      evidenceId: pt.evidenceIds?.[0] ?? pt.id,
      evidenceIds: pt.evidenceIds ?? [pt.id],
      agentId: pt.agentId,
      kind: pt.kind,
      label: actionTitle(pt),
      startedAt: t,
      endedAt: t,
      isPoint: true,
      status: statusLabel(pt.status),
      isError: isErrorStatus(pt.status),
      detail:
        pt.detail ??
        (pt.sourceKind === "session"
          ? `session toolResult · ${statusLabel(pt.status)}`
          : statusLabel(pt.status)),
    });
  }
  items.sort((a, b) => a.startedAt - b.startedAt || a.endedAt - b.endedAt);

  const times = items.flatMap((it) => [it.startedAt, it.endedAt]);
  for (const span of timeline.spans ?? []) {
    const s = dateValue(span.startedAt);
    const e = dateValue(span.endedAt);
    if (Number.isFinite(s)) times.push(s);
    if (Number.isFinite(e)) times.push(e);
  }
  const runStart = dateValue(run.startedAt);
  const runEnd = dateValue(run.endedAt ?? run.latestAt);
  const minT = Number.isFinite(runStart)
    ? runStart
    : times.length
      ? Math.min(...times)
      : 0;
  const maxT = Math.max(
    Number.isFinite(runEnd) ? runEnd : minT,
    times.length ? Math.max(...times) : minT,
    minT + 1000,
  );
  const prevDur = Math.max(1000, state.domainEnd - state.domainStart);
  const wasFull =
    resetWindow ||
    state.winEnd - state.winStart >= prevDur * 0.99 ||
    state.winEnd === 0;

  state.rawTimelineItems = items;
  applyTimelineDedupe();
  state.domainStart = minT;
  state.domainEnd = maxT;
  if (wasFull) {
    state.winStart = 0;
    state.winEnd = maxT - minT;
  } else {
    const dur = maxT - minT;
    state.winStart = Math.max(0, Math.min(state.winStart, dur));
    state.winEnd = Math.max(state.winStart + 1000, Math.min(state.winEnd, dur));
  }
}

function totalDurationMs() {
  return Math.max(1000, state.domainEnd - state.domainStart);
}

function setWindow(s, e, immediateTraj = false) {
  const dur = totalDurationMs();
  const minSpan = Math.min(dur, 250);
  const span = Math.max(minSpan, Math.min(dur, e - s));
  const a = Math.max(0, Math.min(s, dur - span));
  state.winStart = a;
  state.winEnd = a + span;
  state.trajLimit = 60;
  if (!rafPending) {
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      syncMinimapSelection();
      renderSwimlane();
    });
  }
  clearTimeout(trajDebounce);
  if (immediateTraj) {
    renderTrajectory();
  } else {
    trajDebounce = setTimeout(renderTrajectory, 80);
  }
  scheduleTimelineWindow();
  saveNavigation(true);
}

function scheduleTimelineWindow() {
  ++state.timelineGeneration;
  clearTimeout(timelineLoadTimer);
  timelineLoadTimer = setTimeout(() => loadTimelineWindow().catch(showError), 120);
  saveNavigation();
}

async function loadTimelineWindow(focus) {
  if (!state.run) return;
  const generation = state.generation;
  const request = ++state.timelineGeneration;
  const params = new URLSearchParams();
  if (focus) params.set("focus", focus);
  else {
    params.set("from", String(Math.floor(state.domainStart + (state.scale === "duration" ? state.winStart : 0))));
    params.set("to", String(Math.ceil(state.scale === "duration" ? state.domainStart + state.winEnd : state.domainEnd)));
    if (state.agentFilter) params.set("agentId", state.agentFilter);
    if (state.memberFilter) params.set("memberId", state.memberFilter);
    if (state.timelineFocus) params.set("focus", state.timelineFocus);
  }
  const page = await api(runPath(`/timeline?${params}`));
  if (generation !== state.generation || request !== state.timelineGeneration) return;
  state.timelinePage = page;
  mmBuiltKey = "";
  rebuildTimelineModel(false);
  if (focus) {
    state.timelineFocus = focus;
    if (state.agentFilter && page.focus?.agentId !== state.agentFilter) state.agentFilter = "";
    if (page.focus?.time !== null && Number.isFinite(page.from) && Number.isFinite(page.to)) {
      state.scale = "duration";
      for (const item of document.querySelectorAll("[data-scale]")) {
        item.classList.toggle("active", item.dataset.scale === state.scale);
      }
      setWindow(page.from - state.domainStart, page.to - state.domainStart, true);
    }
    renderSummary();
  } else renderTimelineArea();
  return page;
}

async function locateRecord(id, inspect = true) {
  const generation = state.generation;
  clearTimeout(timelineLoadTimer);
  const page = await loadTimelineWindow(id);
  if (!page || generation !== state.generation) return;
  switchView("timeline");
  if (inspect) await inspectRecord(id);
}

function zoomAround(anchorMs, scaleFactor) {
  const dur = totalDurationMs();
  const curSpan = state.winEnd - state.winStart;
  const frac = Math.max(
    0,
    Math.min(1, (anchorMs - state.winStart) / Math.max(1, curSpan)),
  );
  const nextSpan = Math.max(
    Math.min(dur, 250),
    Math.min(dur, curSpan * scaleFactor),
  );
  setWindow(anchorMs - frac * nextSpan, anchorMs + (1 - frac) * nextSpan);
}

function panByFraction(fracDelta) {
  const dur = totalDurationMs();
  const span = state.winEnd - state.winStart;
  if (span >= dur * 0.999) return;
  const ns = Math.max(0, Math.min(dur - span, state.winStart + span * fracDelta));
  setWindow(ns, ns + span);
}

// ============================================================================
// SUMMARY, TABS & CONTROLS
// ============================================================================
function renderSummary() {
  const run = state.run;
  if (!run) return;
  const reportOnly = run.kind === "harness";
  for (const tab of document.querySelectorAll("[data-view]")) {
    tab.hidden = reportOnly && tab.dataset.view !== "artifacts";
  }
  $("#follow").hidden = reportOnly;
  $("#cursor-readout").hidden = reportOnly;
  const bookmarks = $("#replay-bookmarks");
  if (bookmarks) {
    bookmarks.hidden = true;
    bookmarks.replaceChildren();
  }
  const info = replayInfo(run);
  $("#run-title").textContent = runTitle(run);
  if (!document.documentElement.classList?.contains("embed-mode")) document.title = `${runTitle(run)} · AnySwarm Trace Viewer`;
  $("#run-harness").textContent = info?.category ?? run.harness ?? "Run";
  $("#run-subtitle").textContent = info?.description ?? "Recorded run activity";
  const identityEl = $("#run-identity");
  if (identityEl) {
    identityEl.replaceChildren();
    appendMetadata(identityEl, [["Runtime ID", run.runtimeId], ["Started (UTC)", run.startedAt], ["Ended (UTC)", run.endedAt]]);
  }
  if (reportOnly) {
    $("#run-subtitle").textContent = info?.description ?? `HARNESS RUN ${run.runId ?? run.id}`;
    $("#live-state").textContent = "Saved Harness report";
    $("#live-state").classList.remove("connected");
    renderStatusCells([
      ["Business outcome", run.outcome?.status ?? run.status],
      ["Export", run.export ?? "Not recorded"],
      ["Cleanup", run.cleanup ?? "Not recorded"],
    ]);
    $("#service-states")?.replaceChildren();
    $("#attention")?.replaceChildren();
    const notice = element("div", "gap");
    const gaps = (run.gaps ?? []).map(gap => element("div", "gap", gap.message ?? pretty(gap)));
    if (run.linkedRuntime) {
      notice.append(element("span", "", "A matching Runtime record is available. "));
      const openRuntime = button("Open Runtime trace", "button", () => openRun(run.linkedRuntime.id).catch(showError));
      openRuntime.dataset.reportAction = "runtime";
      notice.append(openRuntime);
    } else {
      notice.textContent = (gaps.length ? "" : "No Runtime record found. ") + "Showing the saved Harness report.";
    }
    $("#gaps").replaceChildren(notice, ...gaps);
    renderFiles();
    return;
  }
  const start = dateValue(run.startedAt);
  const end = dateValue(run.endedAt);
  const modelCnt = run.activityCounts?.model ?? state.timelineItems.filter((i) => i.kind === "model").length;
  const cells = [
    [run.replay ? "Peers" : "Agents", run.agents?.length ?? 0],
    ["Duration", Number.isFinite(end) && Number.isFinite(start) ? duration(Math.round((end - start) / 1000) * 1000) : "Open boundary"],
    ["Model requests", modelCnt.toLocaleString()],
  ];
  const final = run.replay && run.outcome?.result?.final;
  if (final) cells.push(["Independent final", `${final.score.toFixed(6)} · ${final.verdict}`]);
  else if (run.id === "p-limit-handoff") cells.push(["Result", "Handoff report"]);
  renderStatusCells(cells);

  const serviceStates = $("#service-states");
  if (serviceStates) {
    const snapshots = run.serviceStates ?? [];
    const group = element("details", "relation-card");
    group.append(element("summary", "", `Service states (${snapshots.length})`));
    for (const snapshot of snapshots) {
      const row = element("div", "relation-evidence");
      row.append(element("span", "", `${snapshot.serviceId} · ${snapshot.status}`));
      if (snapshot.evidenceId) row.append(button("Inspect state", "button", () => inspectRecord(snapshot.evidenceId)));
      else if (snapshot.path) row.append(button("Open recorded state", "button", () => inspectFile(snapshot.path)));
      group.append(row);
    }
    serviceStates.replaceChildren(...(snapshots.length ? [group] : []));
  }

  // Sync Events tab select
  const prevSelect = $("#agent-filter").value;
  $("#agent-filter").replaceChildren(new Option("All Agents", ""));
  for (const agent of run.agents ?? []) {
    $("#agent-filter").append(
      new Option(agentName(agent), agent.id),
    );
  }
  $("#agent-filter").value = prevSelect;

  const memberSelect = $("#member-filter");
  if (memberSelect) {
    memberSelect.replaceChildren(new Option("All members / instances", ""));
    for (const member of run.members ?? []) memberSelect.append(new Option(`${member.label} · ${member.instances.length} instances`, member.id));
    memberSelect.value = state.memberFilter;
    memberSelect.hidden = !(run.members?.length);
  }
  if ($("#member-view")) { $("#member-view").value = state.memberView; $("#member-view").hidden = !(run.members?.length); }
  // Timeline Agent pills
  const pills = $("#agent-pills");
  pills.replaceChildren();
  const addAgentPill = (id, label) => {
    const b = button(
      label,
      `seg-button${state.agentFilter === id ? " active" : ""}`,
      () => {
        state.agentFilter = id;
        state.searchHistory = [];
        state.searchCursor = 0;
        if (state.timelineSearch.trim()) loadTimelineSearch(0).catch(showError);
        scheduleTimelineWindow();
        renderSummary();
      },
    );
    pills.append(b);
  };
  addAgentPill("", "All");
  for (const agent of run.agents ?? []) {
    addAgentPill(agent.id, agentName(agent));
  }

  const hasSpawns = (run.relations ?? []).some((r) => r.kind === "spawn");
  $("#spawn-wrap").hidden = !hasSpawns;

  $("#gaps").replaceChildren(
    ...(run.gaps ?? []).map((gap) =>
      element("div", "gap", `Trace gap · ${gap.message ?? pretty(gap)}`),
    ),
  );
  const flowCount = run.serviceFlow?.totalCalls ?? run.activityCounts?.service ?? run.relations?.length ?? 0;
  $("#relation-count").hidden = !flowCount;
  $("#relation-count").textContent = String(flowCount);
  const tabLabel = $("#relation-tab-label");
  if (tabLabel) tabLabel.textContent = "Services";
  const reviewFilter = $("#type-filter").querySelector('option[value="peer.review"]');
  if (reviewFilter) reviewFilter.hidden = !(run.replay && run.outcome?.result?.reviewCount);
  $("#event-total-count").textContent = (run.replay?.eventCount ?? run.total ?? 0).toLocaleString();

  renderTimelineArea();
  renderRelations();
  renderFiles();
  renderAttention();
}

function renderStatusCells(cells) {
  $("#status-strip").replaceChildren(...cells.map(([label, value]) => {
    const cell = element("div", "status-cell");
    cell.append(
      element("div", "status-label", label),
      element("div", `status-value ${statusClass(value)}`, statusLabel(value)),
    );
    cell.title = pretty(value);
    return cell;
  }));
}

// ============================================================================
// PERSISTENT 60FPS OVERVIEW MINIMAP NAVIGATOR
// ============================================================================
function buildMinimapBase() {
  const run = state.run;
  const sec = $("#minimap-section");
  const hasProfile = Boolean(run?.timelineProfile?.series);
  const show = state.scale === "duration" && (state.timelineItems.length > 0 || hasProfile);
  sec.hidden = !show;
  if (!show || !run) return;

  const wrap = $("#minimap-wrap");
  const W = Math.max(520, wrap.clientWidth || 960);
  const H = 46;
  const dur = totalDurationMs();
  const buildKey = `${run.id}:${hasProfile ? run.timelineProfile.totalEntries : state.timelineItems.length}:${Math.round(W)}`;
  if (mmBuiltKey === buildKey && $("#mm-svg")) {
    syncMinimapSelection();
    return;
  }
  mmBuiltKey = buildKey;
  mmWidth = W;

  const agents = run.agents ?? [];
  const laneH = (H - 8) / Math.max(1, agents.length);
  const xFull = (relMs) => (relMs / dur) * W;

  const svg = svgEl("svg", {
    id: "mm-svg",
    viewBox: `0 0 ${W} ${H}`,
    width: "100%",
    height: H,
    style: "display:block; cursor:pointer;",
  });
  svg.append(svgEl("rect", { x: 0, y: 0, width: W, height: H, fill: "var(--bg)" }));

  const barsG = svgEl("g", { style: "pointer-events:none;" });
  const profile = run.timelineProfile;
  agents.forEach((ag, ai) => {
    const y = 4 + ai * laneH;
    const h = Math.max(3, laneH - 2.5);
    const col = AGENT_COLORS[ai % AGENT_COLORS.length];
    barsG.append(
      svgEl("line", {
        x1: 0,
        y1: y + h / 2,
        x2: W,
        y2: y + h / 2,
        stroke: "var(--border)",
        "stroke-width": 0.6,
      }),
    );
    const agSeries = profile?.series?.[ag.id];
    if (agSeries) {
      const pSpan = Math.max(1, profile.to - profile.from);
      const bCount = Math.max(1, profile.bucketCount || 120);
      const bw = Math.max(1.5, (pSpan / bCount / dur) * W);
      const byBucket = new Map();
      let maxCnt = 1;
      for (const [kind, cells] of Object.entries(agSeries)) {
        for (const [idx, count, activeMs, errs] of cells) {
          const prev = byBucket.get(idx) || { count: 0, activeMs: 0, errs: 0 };
          prev.count += count;
          prev.activeMs += activeMs;
          prev.errs += errs;
          if (prev.count > maxCnt) maxCnt = prev.count;
          byBucket.set(idx, prev);
        }
      }
      for (const [idx, cell] of byBucket) {
        const bStart = profile.from + (idx / bCount) * pSpan - state.domainStart;
        const x1 = xFull(bStart);
        const intensity = Math.min(1, Math.max(0.25, Math.sqrt(cell.count / maxCnt)));
        const bh = Math.max(2, h * intensity);
        barsG.append(
          svgEl("rect", {
            x: x1.toFixed(1),
            y: (y + (h - bh)).toFixed(1),
            width: Math.max(1.5, bw - 0.5).toFixed(1),
            height: bh.toFixed(1),
            rx: 0.8,
            fill: cell.errs > 0 ? "var(--red)" : col,
            opacity: cell.errs > 0 ? 0.92 : (0.35 + intensity * 0.55).toFixed(2),
          }),
        );
      }
    } else {
      for (const it of state.timelineItems) {
        if (it.agentId !== ag.id || (it.kind !== "model" && !it.isError)) continue;
        const x1 = xFull(it.startedAt - state.domainStart);
        const x2 = xFull(it.endedAt - state.domainStart);
        barsG.append(
          svgEl("rect", {
            x: x1.toFixed(1),
            y: y.toFixed(1),
            width: Math.max(1.2, x2 - x1).toFixed(1),
            height: h.toFixed(1),
            rx: 1,
            fill: it.isError ? "var(--red)" : col,
            opacity: it.isError ? 0.95 : 0.65,
          }),
        );
      }
    }
  });
  svg.append(barsG);

  svg.append(
    svgEl("rect", {
      id: "mm-mask-l",
      x: 0,
      y: 0,
      width: 0,
      height: H,
      fill: "var(--brush-mask)",
      style: "pointer-events:none;",
    }),
    svgEl("rect", {
      id: "mm-mask-r",
      x: W,
      y: 0,
      width: 0,
      height: H,
      fill: "var(--brush-mask)",
      style: "pointer-events:none;",
    }),
    svgEl("rect", {
      id: "mm-win",
      x: 0,
      y: 2,
      width: W,
      height: H - 4,
      rx: 3,
      fill: "var(--accent)",
      "fill-opacity": 0.1,
      stroke: "var(--accent)",
      "stroke-width": 1.6,
      style: "cursor:grab;",
    }),
  );

  for (const id of ["mm-left", "mm-right"]) {
    const g = svgEl("g", { id, style: "cursor:ew-resize;" });
    g.append(
      svgEl("rect", { x: -7, y: 1, width: 14, height: H - 2, fill: "transparent" }),
      svgEl("rect", { x: -4, y: 2, width: 8, height: H - 4, rx: 2.5, fill: "var(--accent)" }),
      svgEl("line", { x1: -1.2, y1: 15, x2: -1.2, y2: H - 15, stroke: "#ffffff", "stroke-width": 1.2, "stroke-linecap": "round" }),
      svgEl("line", { x1: 1.2, y1: 15, x2: 1.2, y2: H - 15, stroke: "#ffffff", "stroke-width": 1.2, "stroke-linecap": "round" }),
    );
    svg.append(g);
  }

  wrap.replaceChildren(svg);

  const toMs = (clientX) => {
    const rect = svg.getBoundingClientRect();
    return Math.max(0, Math.min(dur, ((clientX - rect.left) / rect.width) * dur));
  };
  let dragMode = null;
  let anchorMs = 0;
  let initS = 0;
  let initE = 0;

  svg.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    const ms = toMs(e.clientX);
    initS = state.winStart;
    initE = state.winEnd;
    anchorMs = ms;
    const handle = e.target.closest("#mm-left, #mm-right");
    if (handle?.id === "mm-left") {
      dragMode = "left";
    } else if (handle?.id === "mm-right") {
      dragMode = "right";
    } else if (e.target.id === "mm-win") {
      if (initE - initS < dur * 0.995) {
        dragMode = "pan";
        $("#mm-win").style.cursor = "grabbing";
      } else {
        dragMode = "brush";
      }
    } else {
      const span = initE - initS;
      if (span < dur * 0.995) {
        const ns = Math.max(0, Math.min(dur - span, ms - span / 2));
        setWindow(ns, ns + span);
        initS = ns;
        initE = ns + span;
        anchorMs = ms;
        dragMode = "pan";
      } else {
        dragMode = "brush";
      }
    }
  });

  svg.addEventListener("pointermove", (e) => {
    if (!dragMode) return;
    const ms = toMs(e.clientX);
    const minS = Math.min(dur, 250);
    if (dragMode === "pan") {
      const span = initE - initS;
      const ns = Math.max(0, Math.min(dur - span, initS + (ms - anchorMs)));
      setWindow(ns, ns + span);
    } else if (dragMode === "left") {
      setWindow(Math.min(ms, initE - minS), initE);
    } else if (dragMode === "right") {
      setWindow(initS, Math.max(ms, initS + minS));
    } else if (dragMode === "brush") {
      if (Math.abs(ms - anchorMs) > dur * 0.003) {
        setWindow(Math.min(anchorMs, ms), Math.max(anchorMs, ms));
      }
    }
  });

  const endDrag = () => {
    if (!dragMode) return;
    dragMode = null;
    const winEl = $("#mm-win");
    if (winEl) winEl.style.cursor = "grab";
    renderTrajectory();
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);
  svg.addEventListener("dblclick", () => setWindow(0, totalDurationMs(), true));
  svg.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.15) {
        panByFraction(e.deltaX / 550);
        return;
      }
      const anchor = toMs(e.clientX);
      const factor = Math.exp(Math.max(-80, Math.min(80, e.deltaY)) * 0.0045);
      zoomAround(anchor, factor);
    },
    { passive: false },
  );

  syncMinimapSelection();
}

function syncMinimapSelection() {
  if (!state.run || state.scale !== "duration" || !$("#mm-svg")) return;
  const dur = totalDurationMs();
  const W = mmWidth || 960;
  const x1 = (state.winStart / dur) * W;
  const x2 = (state.winEnd / dur) * W;
  const bw = Math.max(12, x2 - x1);
  const bx1 = Math.min(W - bw, Math.max(0, x1));
  const bx2 = bx1 + bw;

  $("#mm-mask-l").setAttribute("width", bx1.toFixed(1));
  $("#mm-mask-r").setAttribute("x", bx2.toFixed(1));
  $("#mm-mask-r").setAttribute("width", Math.max(0, W - bx2).toFixed(1));
  $("#mm-win").setAttribute("x", bx1.toFixed(1));
  $("#mm-win").setAttribute("width", bw.toFixed(1));
  $("#mm-left").setAttribute("transform", `translate(${bx1.toFixed(1)}, 0)`);
  $("#mm-right").setAttribute("transform", `translate(${bx2.toFixed(1)}, 0)`);

  const zoomX = dur / Math.max(1, state.winEnd - state.winStart);
  $("#window-label").textContent =
    `${formatRel(state.winStart)} → ${formatRel(state.winEnd)} (${duration(state.winEnd - state.winStart)})`;
  $("#zoom-readout").textContent =
    zoomX < 1.05 ? "1.0×" : `${zoomX < 10 ? zoomX.toFixed(1) : Math.round(zoomX)}×`;
}

// ============================================================================
// ZERO-OVERLAP LAYOUT ENGINE (1px Gap Clamping + Sequential LOD Merging)
// ============================================================================
function layoutTrackBars(trackItems, xOf, isPointTrack) {
  if (!trackItems.length) return { rects: [], merged: 0, overlaps: 0 };
  const sorted = [...trackItems].sort(
    (a, b) => a.startedAt - b.startedAt || a.endedAt - b.endedAt,
  );
  const rects = [];
  let merged = 0;

  for (const it of sorted) {
    const x1 = xOf(it.startedAt - state.domainStart);
    const rawX2 =
      isPointTrack || it.isPoint
        ? x1 + 4.5
        : xOf(it.endedAt - state.domainStart);
    const last = rects[rects.length - 1];

    if (last && x1 < last.x2 + 1.2) {
      if (
        !isPointTrack &&
        !it.isPoint &&
        x1 >= last.rawX2 + 1.2 &&
        x1 - 1.2 - last.x1 >= 1.5
      ) {
        last.x2 = x1 - 1.2;
        rects.push({
          x1,
          x2: Math.max(x1 + 2, rawX2),
          rawX2,
          items: [it],
          hasError: it.isError,
        });
      } else {
        last.x2 = Math.max(last.x2, Math.max(x1 + 2.5, rawX2));
        last.rawX2 = Math.max(last.rawX2, rawX2);
        last.items.push(it);
        if (it.isError) last.hasError = true;
        merged++;
      }
    } else {
      const minW = isPointTrack || it.isPoint ? 5 : 2.5;
      rects.push({
        x1,
        x2: Math.max(x1 + minW, rawX2),
        rawX2,
        items: [it],
        hasError: it.isError,
      });
    }
  }

  let overlaps = 0;
  for (let i = 0; i < rects.length - 1; i++) {
    if (rects[i].x2 > rects[i + 1].x1 + 0.01) overlaps++;
  }
  return { rects, merged, overlaps };
}

// ============================================================================
// SWIMLANE RENDERER (Explicit Left Sub-Tracks: Input / Model / Tools / Service)
// ============================================================================
function timelineLanes() {
  const run = state.run;
  const agents = (run?.agents ?? []).filter(agent => (!state.agentFilter || agent.id === state.agentFilter) &&
    (!state.memberFilter || agent.memberId === state.memberFilter));
  if (state.memberView === "instances" || state.agentFilter || !run?.members?.length) return agents;
  return [...run.members.filter(member => !state.memberFilter || member.id === state.memberFilter).map(member => ({
    id: `member:${member.id}`, memberId: member.id, memberGroup: true,
    label: `${member.label} · ${member.instances.length}`, profile: "member",
    instanceIds: member.instances.map(instance => instance.agentId),
  })), ...agents.filter(agent => !agent.memberId)];
}

function laneContains(lane, agentId) {
  return lane.instanceIds ? lane.instanceIds.includes(agentId) : lane.id === agentId;
}

function timelineRail(width) {
  return width < 540 ? 104 : 172;
}

function resolveThemeTokens() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fb) => cs.getPropertyValue(name).trim() || fb;
  return {
    surface: v("--surface", "#ffffff"),
    subtle: v("--subtle", "#f5f6f8"),
    border: v("--border", "#e2e5ea"),
    strong: v("--strong", "#cfd5de"),
    grid: v("--grid-svg", "#eceff3"),
    ink: v("--ink", "#111827"),
    secondary: v("--secondary", "#4b5563"),
    muted: v("--muted", "#6b7280"),
    accent: v("--accent", "#2563eb"),
    accentSoft: v("--accent-soft", "#dbeafe"),
    teal: v("--teal", "#0d9488"),
    purple: v("--purple", "#7c3aed"),
    amber: v("--amber", "#d97706"),
    red: v("--red", "#dc2626"),
    green: v("--green", "#059669"),
    fontMono: v("--font-mono", "ui-monospace, SFMono-Regular, Menlo, monospace"),
    fontPixel: v("--font-pixel", "ui-monospace, SFMono-Regular, Menlo, monospace"),
  };
}

function resolveColorVar(colorExpr, T) {
  const map = {
    "var(--accent)": T.accent,
    "var(--teal)": T.teal,
    "var(--purple)": T.purple,
    "var(--amber)": T.amber,
    "var(--red)": T.red,
    "var(--green)": T.green,
  };
  return map[colorExpr] || colorExpr;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function getActiveProfile(run) {
  if (!run || state.scale !== "duration" || state.rawTracks) return null;
  const page = state.timelinePage;
  if (page?.profile?.series) return page.profile;
  if ((!page || page.overview) && run.timelineProfile?.series && (run.spansTruncated || run.replay)) {
    return run.timelineProfile;
  }
  return null;
}

function profileLaneKinds(profile, lane) {
  const kinds = new Set();
  const agentIds = lane.instanceIds ? lane.instanceIds : [lane.id];
  for (const id of agentIds) {
    const agSeries = profile.series?.[id];
    if (!agSeries) continue;
    for (const [k, cells] of Object.entries(agSeries)) {
      if (cells && cells.length) kinds.add(k);
    }
  }
  for (const lm of profile.landmarks ?? []) {
    if (laneContains(lane, lm.agentId) && lm.kind) kinds.add(lm.kind);
  }
  return kinds;
}

function renderSwimlane() {
  const run = state.run;
  const host = $("#timeline");
  if (!run || !host) return;

  const scroller = $("#swimlane-scroll");
  const availW = Math.max(310, scroller.clientWidth || 960);
  const railW = timelineRail(availW);
  const padR = 18;
  const trackW = availW - railW - padR;
  const rulerH = 26;
  const headH = 24;
  const subH = 22;
  const laneGap = 8;

  const agents = timelineLanes();
  const activeProfile = getActiveProfile(run);
  if (!agents.length || (!state.timelineItems.length && !activeProfile)) {
    host.replaceChildren(
      element(
        "div",
        "empty-state",
        "No recorded timing boundaries are available. Open the Events tab to inspect raw records.",
      ),
    );
    $("#overlap-badge").textContent = "0 OVERLAPS";
    return;
  }

  const dur = totalDurationMs();
  const winSpan = Math.max(1, state.winEnd - state.winStart);
  const xOf = (relMs) =>
    railW + 8 + ((relMs - state.winStart) / winSpan) * (trackW - 16);

  // Determine vertical geometry per Agent
  let curY = rulerH;
  const geom = [];
  for (const ag of agents) {
    const active = activeProfile
      ? profileLaneKinds(activeProfile, ag)
      : new Set(state.timelineItems.filter(item => laneContains(ag, item.agentId)).map(item => item.kind));
    const tracks = TRACK_DEFS.filter(track => active.has(track.key));
    const startY = curY;
    const rowY = {};
    curY += headH;
    for (const td of tracks) {
      rowY[td.key] = curY;
      curY += subH;
    }
    curY += laneGap;
    geom.push({ ag, tracks, startY, rowY });
  }
  const totalH = Math.max(80, curY);

  let seqItems = null;
  let totalW = availW;
  if (state.scale === "sequence") {
    seqItems = state.timelineItems.filter(
      (it) => !state.agentFilter || it.agentId === state.agentFilter,
    );
    const slotW = Math.max(
      10,
      Math.min(28, (trackW - 16) / Math.max(1, seqItems.length)),
    );
    totalW = Math.max(availW, Math.round(railW + 24 + seqItems.length * slotW));
  }

  const isZoomed = state.scale === "duration" && winSpan < dur * 0.995;
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const T = resolveThemeTokens();

  // Reuse or create Canvas + CSS crosshair overlay
  const wrap = element("div", "sl-canvas-wrap");
  wrap.style.position = "relative";
  wrap.style.width = `${totalW}px`;
  wrap.style.height = `${totalH}px`;

  const canvas = document.createElement("canvas");
  canvas.id = "sl-canvas";
  canvas.width = Math.ceil(totalW * dpr);
  canvas.height = Math.ceil(totalH * dpr);
  canvas.style.width = `${totalW}px`;
  canvas.style.height = `${totalH}px`;
  canvas.style.display = "block";
  canvas.style.cursor = isZoomed ? "grab" : "default";

  const crosshairEl = element("div", "sl-crosshair");
  crosshairEl.id = "sl-ch";
  crosshairEl.style.cssText =
    `position:absolute;top:${rulerH}px;height:${totalH - rulerH}px;width:1px;` +
    `border-left:1px dashed ${T.ink};opacity:0.35;pointer-events:none;display:none;left:0;`;

  wrap.append(canvas, crosshairEl);
  host.replaceChildren(wrap);

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  // Background & Ruler
  ctx.fillStyle = T.surface;
  ctx.fillRect(0, 0, totalW, totalH);
  ctx.fillStyle = T.subtle;
  ctx.fillRect(0, 0, totalW, rulerH);

  ctx.strokeStyle = T.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, rulerH + 0.5);
  ctx.lineTo(totalW, rulerH + 0.5);
  ctx.stroke();

  ctx.strokeStyle = T.strong;
  ctx.beginPath();
  ctx.moveTo(railW + 0.5, 0);
  ctx.lineTo(railW + 0.5, totalH);
  ctx.stroke();

  ctx.fillStyle = T.muted;
  ctx.font = `9px ${T.fontPixel}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("AGENT / TRACK", 14, rulerH / 2);

  if (state.scale === "duration") {
    const ticks = availW < 540 ? 3 : 6;
    ctx.font = `9.5px ${T.fontPixel}`;
    for (let i = 0; i <= ticks; i++) {
      const ms = state.winStart + (winSpan * i) / ticks;
      const x = Math.round(xOf(ms)) + 0.5;
      ctx.strokeStyle = T.grid;
      ctx.beginPath();
      ctx.moveTo(x, rulerH);
      ctx.lineTo(x, totalH);
      ctx.stroke();

      ctx.fillStyle = T.muted;
      ctx.textAlign = i === 0 ? "left" : i === ticks ? "right" : "center";
      ctx.fillText(formatRel(ms), x, rulerH / 2);
    }
  } else {
    ctx.fillStyle = T.muted;
    ctx.font = `9.5px ${T.fontPixel}`;
    ctx.textAlign = "left";
    ctx.fillText(
      `EQUAL-WIDTH SEQUENCE (${seqItems.length} RECORDS · SCROLL HORIZONTALLY)`,
      railW + 10,
      rulerH / 2,
    );
  }

  const hitBoxes = [];

  // Lanes & Left Sub-Track Labels
  geom.forEach((g, idx) => {
    if (idx > 0) {
      ctx.strokeStyle = T.strong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, g.startY + 0.5);
      ctx.lineTo(totalW, g.startY + 0.5);
      ctx.stroke();
    }

    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = T.subtle;
    ctx.fillRect(0, g.startY, totalW, headH);
    ctx.restore();

    ctx.fillStyle = resolveColorVar(agentColor(g.ag.id), T);
    ctx.beginPath();
    ctx.arc(15, g.startY + headH / 2, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = T.ink;
    ctx.font = `700 11px ${T.fontMono}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const laneTitle = (g.ag.memberGroup ? g.ag.label : agentName(g.ag)).slice(
      0,
      railW < 120 ? 13 : 24,
    );
    ctx.fillText(laneTitle, 24, g.startY + headH / 2);

    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, g.startY + headH + 0.5);
    ctx.lineTo(totalW, g.startY + headH + 0.5);
    ctx.stroke();

    hitBoxes.push({
      type: "laneHeader",
      x1: 0,
      y1: g.startY,
      x2: railW,
      y2: g.startY + headH,
      ag: g.ag,
    });

    // Subtle execution bracket behind tracks when native execution spans exist
    if (state.scale === "duration" && !activeProfile) {
      const execSpans = (run.spans ?? []).filter(
        (sp) => sp.kind === "execution" && laneContains(g.ag, sp.agentId),
      );
      const trackTop = g.startY + headH + 2;
      const trackH = g.tracks.length * subH - 4;
      for (const ex of execSpans) {
        const s = dateValue(ex.startedAt) - state.domainStart;
        const e = Number.isFinite(dateValue(ex.endedAt))
          ? dateValue(ex.endedAt) - state.domainStart
          : dur;
        if (e < state.winStart || s > state.winEnd) continue;
        const bx1 = Math.max(railW + 4, xOf(s));
        const bx2 = Math.min(totalW - 6, xOf(e));
        if (bx2 > bx1 + 2 && trackH > 0) {
          ctx.save();
          ctx.globalAlpha = 0.28;
          ctx.fillStyle = T.accentSoft;
          roundRectPath(ctx, bx1, trackTop, bx2 - bx1, trackH, 4);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    for (const td of g.tracks) {
      const y = g.rowY[td.key];
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = T.border;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(railW, y + subH + 0.5);
      ctx.lineTo(totalW, y + subH + 0.5);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = resolveColorVar(td.color, T);
      roundRectPath(ctx, 24, y + 7, 5.5, 8, 1.5);
      ctx.fill();

      ctx.fillStyle = T.secondary;
      ctx.font = `500 10.5px ${T.fontMono}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(td.label, railW - 10, y + subH / 2);
    }
  });

  // Clip drawing area to track region
  ctx.save();
  ctx.beginPath();
  ctx.rect(railW + 1, rulerH, totalW - railW - 1, totalH - rulerH);
  ctx.clip();

  let totalMerged = 0;
  let totalOverlaps = 0;
  let densityMode = false;

  if (activeProfile) {
    // MODE A: Full-coverage Multi-Scale Density Profile + Salient Landmarks
    densityMode = true;
    const pFrom = activeProfile.from;
    const pTo = activeProfile.to;
    const pSpan = Math.max(1, pTo - pFrom);
    const bCount = Math.max(1, activeProfile.bucketCount || 120);
    const bDur = pSpan / bCount;

    for (const g of geom) {
      const agentIds = g.ag.instanceIds ? g.ag.instanceIds : [g.ag.id];
      for (const td of g.tracks) {
        const y = g.rowY[td.key] + 3;
        const h = subH - 6;
        const baseColor = resolveColorVar(td.color, T);

        // Merge buckets across member instances if grouped
        const mergedBuckets = new Map();
        let maxCount = 1;
        for (const agId of agentIds) {
          const cells = activeProfile.series?.[agId]?.[td.key] ?? [];
          for (const [idx, count, activeMs, errs, tokens] of cells) {
            const prev = mergedBuckets.get(idx) || { idx, count: 0, activeMs: 0, errs: 0, tokens: 0 };
            prev.count += count;
            prev.activeMs += activeMs;
            prev.errs += errs;
            prev.tokens += tokens || 0;
            if (prev.count > maxCount) maxCount = prev.count;
            mergedBuckets.set(idx, prev);
          }
        }

        for (const cell of mergedBuckets.values()) {
          const bStartAbs = pFrom + cell.idx * bDur;
          const bEndAbs = bStartAbs + bDur;
          const relS = bStartAbs - state.domainStart;
          const relE = bEndAbs - state.domainStart;
          if (relE < state.winStart || relS > state.winEnd) continue;
          const bx1 = Math.max(railW + 4, xOf(relS));
          const bx2 = Math.min(totalW - 6, xOf(relE));
          const bw = Math.max(2.5, bx2 - bx1 - 1);

          // Height strictly reflects how many requests/events occur in this bin.
          const countFrac = cell.count > 0
            ? Math.max(0.22, cell.count / maxCount)
            : 0.16; // continuation of a long span that started in an earlier bin
          const barH = Math.max(3, Math.round(h * countFrac));
          const barY = y + (h - barH);

          ctx.save();
          ctx.globalAlpha = cell.errs > 0 ? 0.92 : cell.count > 0 ? 0.48 + countFrac * 0.46 : 0.28;
          ctx.fillStyle = cell.errs > 0 ? T.red : baseColor;
          roundRectPath(ctx, bx1, barY, bw, barH, 1.5);
          ctx.fill();
          if (cell.errs > 0) {
            ctx.globalAlpha = 1;
            ctx.fillStyle = T.red;
            ctx.fillRect(bx1, y, bw, 2.5);
          }
          ctx.restore();

          hitBoxes.push({
            type: "bucket",
            x1: bx1,
            y1: y,
            x2: bx1 + bw,
            y2: y + h,
            kind: td.key,
            agentLabel: g.ag.memberGroup ? g.ag.label : agentName(g.ag),
            bucket: { ...cell, startAbs: bStartAbs, endAbs: bEndAbs, relS, relE },
          });
        }
      }
    }

    // Draw salient landmarks (milestones & errors) on top of density bars
    for (const lm of activeProfile.landmarks ?? []) {
      const g = geom.find((x) => laneContains(x.ag, lm.agentId));
      if (!g) continue;
      const trackKey = g.rowY[lm.kind] !== undefined ? lm.kind : g.tracks[0]?.key;
      if (!trackKey || g.rowY[trackKey] === undefined) continue;
      const lmAbs = dateValue(lm.time ?? lm.startedAt);
      if (!Number.isFinite(lmAbs)) continue;
      const relMs = lmAbs - state.domainStart;
      if (relMs < state.winStart || relMs > state.winEnd) continue;
      const cx = xOf(relMs);
      const cy = g.rowY[trackKey] + subH / 2;
      const err = isErrorStatus(lm.status);
      const isWin = /final\.|candidate\.best|train\.returned/.test(lm.operation ?? lm.label ?? "");
      const r = isWin ? 5.2 : 4.2;

      ctx.save();
      ctx.fillStyle = err ? T.red : isWin ? T.green : T.teal;
      ctx.strokeStyle = T.surface;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      hitBoxes.push({
        type: "landmark",
        x1: cx - 7,
        y1: cy - 7,
        x2: cx + 7,
        y2: cy + 7,
        kind: lm.kind,
        landmark: lm,
      });
    }
  } else if (state.scale === "duration") {
    // MODE B: Atomic Spans + Parallel Sub-Row Stacking + True Dense-Only Binned Histograms
    for (const g of geom) {
      for (const td of g.tracks) {
        const y = g.rowY[td.key] + 3;
        const h = subH - 6;
        const baseColor = resolveColorVar(td.color, T);
        const trackItems = state.timelineItems.filter(
          (it) =>
            laneContains(g.ag, it.agentId) &&
            it.kind === td.key &&
            it.endedAt - state.domainStart >= state.winStart &&
            it.startedAt - state.domainStart <= state.winEnd,
        );
        if (!trackItems.length) continue;
        const isPointTrack =
          td.key === "input" || td.key === "research" || (td.key === "tool" && !run.hasNative);

        // Helper to draw a single atomic span bar cleanly
        const drawAtomicSpan = (it, sx1, sx2, sy, sh) => {
          const bx1 = Math.max(railW + 4, sx1);
          const bx2 = Math.min(totalW - 6, sx2);
          const bw = Math.max(2, bx2 - bx1);
          const fill = it.isError ? T.red : baseColor;
          const isSel = isSelectedTimelineItem(it);
          const isHov = state.hovered === it.id;

          ctx.save();
          ctx.fillStyle = fill;
          ctx.globalAlpha = 0.88;
          roundRectPath(ctx, bx1, sy, bw, sh, isPointTrack ? 2 : 2.5);
          ctx.fill();
          if (isSel || isHov) {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = T.ink;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
          if (bw >= 38 && sh >= 10 && (td.key === "tool" || td.key === "service" || td.key === "research")) {
            const shortName = it.label.split(".").pop();
            const maxChars = Math.max(3, Math.floor((bw - 8) / 5.6));
            ctx.globalAlpha = 1;
            ctx.fillStyle = "#ffffff";
            ctx.font = `700 8.5px ${T.fontMono}`;
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.fillText(shortName.slice(0, maxChars), bx1 + 4, sy + sh / 2 + 0.5);
          }
          ctx.restore();

          hitBoxes.push({
            type: "items",
            x1: bx1,
            y1: sy,
            x2: bx1 + bw,
            y2: sy + sh,
            kind: td.key,
            items: [it],
          });
        };

        const { rects, merged, overlaps } = layoutTrackBars(
          trackItems,
          xOf,
          isPointTrack,
        );
        totalOverlaps += overlaps;

        // Pass 1: Precompute true dense histogram clusters so we normalize bin heights consistently across the track
        const denseBinPlans = new Map();
        let trackMaxBinCount = 1;
        for (const r of rects) {
          const bx1 = Math.max(railW + 4, r.x1);
          const bx2 = Math.min(totalW - 6, r.x2);
          const bw = Math.max(2, bx2 - bx1);
          const avgW = bw / Math.max(1, r.items.length);
          // Only bin into a histogram when items are genuinely crammed (< 6px per item on average & >= 4 items)
          if (r.items.length >= 4 && avgW < 6 && bw >= 16) {
            const targetBinW = Math.max(8, Math.min(14, bw / Math.min(r.items.length, Math.floor(bw / 8))));
            const numBins = Math.max(2, Math.min(r.items.length, Math.floor(bw / targetBinW)));
            const binW = bw / numBins;
            const cStart = r.items[0].startedAt;
            const cEnd = Math.max(cStart + 1, r.items[r.items.length - 1].endedAt);
            const binSpan = (cEnd - cStart) / numBins;
            const bins = Array.from({ length: numBins }, (_, bi) => ({ bi, items: [], errs: 0 }));
            for (const it of r.items) {
              // Count each atomic request ONCE (in its start bin) so height = exact request count in bin
              const bi = Math.max(0, Math.min(numBins - 1, Math.floor((it.startedAt - cStart) / binSpan)));
              bins[bi].items.push(it);
              if (it.isError) bins[bi].errs++;
              if (bins[bi].items.length > trackMaxBinCount) trackMaxBinCount = bins[bi].items.length;
            }
            denseBinPlans.set(r, { bx1, bw, binW, bins });
          }
        }

        // Pass 2: Draw each rect cleanly
        for (const r of rects) {
          const bx1 = Math.max(railW + 4, r.x1);
          const bx2 = Math.min(totalW - 6, r.x2);
          const bw = Math.max(2, bx2 - bx1);
          const isCluster = r.items.length > 1;
          const densePlan = denseBinPlans.get(r);

          if (densePlan) {
            // Truly dense crammed region: draw count-proportional histogram bins
            totalMerged += r.items.length - 1;
            for (const bin of densePlan.bins) {
              if (!bin.items.length) continue;
              const cx = densePlan.bx1 + bin.bi * densePlan.binW;
              const cw = Math.max(3, densePlan.binW - 1.5);
              const frac = Math.max(0.22, bin.items.length / trackMaxBinCount);
              const ch = Math.max(3, Math.round(h * frac));
              const cy = y + (h - ch);
              ctx.save();
              ctx.fillStyle = bin.errs > 0 ? T.red : baseColor;
              ctx.globalAlpha = bin.errs > 0 ? 0.94 : 0.48 + frac * 0.46;
              roundRectPath(ctx, cx, cy, cw, ch, 1.5);
              ctx.fill();
              ctx.restore();

              hitBoxes.push({
                type: "items",
                x1: cx,
                y1: y,
                x2: cx + cw,
                y2: y + h,
                kind: td.key,
                items: bin.items,
              });
            }
          } else if (isCluster && !isPointTrack && bw / r.items.length >= 6) {
            // Wide individual spans that touched or ran in parallel:
            // keep every request atomic! Stack genuinely overlapping spans into sub-rows; separate touching spans with 1.2px gaps.
            const subRows = [];
            for (const it of r.items) {
              const ix1 = xOf(it.startedAt - state.domainStart);
              const ix2 = Math.max(ix1 + 3, xOf(it.endedAt - state.domainStart));
              let placed = false;
              for (const row of subRows) {
                const prev = row[row.length - 1];
                if (ix1 >= prev.x2 - 1.5) {
                  if (ix1 < prev.x2 + 1.2 && prev.x2 - prev.x1 > 3.5) {
                    prev.x2 = Math.max(prev.x1 + 2, ix1 - 1.2);
                  }
                  row.push({ it, x1: ix1, x2: ix2 });
                  placed = true;
                  break;
                }
              }
              if (!placed) subRows.push([{ it, x1: ix1, x2: ix2 }]);
            }
            const rowCount = Math.min(3, subRows.length);
            const gapY = rowCount > 1 ? 1.5 : 0;
            const rowH = Math.max(4, (h - gapY * (rowCount - 1)) / rowCount);
            subRows.forEach((row, ri) => {
              const sy = y + Math.min(ri, rowCount - 1) * (rowH + gapY);
              for (const seg of row) {
                drawAtomicSpan(seg.it, seg.x1, seg.x2, sy, rowH);
              }
            });
          } else if (!isCluster) {
            drawAtomicSpan(r.items[0], r.x1, r.x2, y, h);
          } else {
            // Compact sub-pixel cluster (narrower than 16px or <4 items tightly packed)
            totalMerged += r.items.length - 1;
            const fill = r.hasError ? T.red : baseColor;
            const isSel = r.items.some(isSelectedTimelineItem);
            ctx.save();
            ctx.fillStyle = fill;
            ctx.globalAlpha = 0.92;
            roundRectPath(ctx, bx1, y, bw, h, 2.5);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.strokeStyle = T.ink;
            ctx.lineWidth = isSel ? 1.8 : 0.75;
            ctx.stroke();
            if (bw >= 14) {
              ctx.fillStyle = "#ffffff";
              ctx.font = `8px ${T.fontPixel}`;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(String(r.items.length), bx1 + bw / 2, y + h / 2 + 0.5);
            }
            ctx.restore();

            hitBoxes.push({
              type: "items",
              x1: bx1,
              y1: y,
              x2: bx1 + bw,
              y2: y + h,
              kind: td.key,
              items: r.items,
            });
          }
        }
      }
    }
  } else {
    // MODE C: Equal-Width Sequence Scale
    const slotW = Math.max(
      10,
      Math.min(28, (trackW - 16) / Math.max(1, seqItems.length)),
    );
    seqItems.forEach((it, idx) => {
      const g = geom.find((x) => laneContains(x.ag, it.agentId));
      if (!g || g.rowY[it.kind] === undefined) return;
      const td = TRACK_DEFS.find((t) => t.key === it.kind);
      const x = railW + 8 + idx * slotW;
      const w = Math.max(6, slotW - 2);
      const y = g.rowY[it.kind] + 3.5;
      const h = subH - 7;
      const fill = it.isError ? T.red : resolveColorVar(td.color, T);
      const isSel = isSelectedTimelineItem(it);
      ctx.save();
      ctx.fillStyle = fill;
      ctx.globalAlpha = 0.86;
      roundRectPath(ctx, x, y, w, h, 2.5);
      ctx.fill();
      if (isSel) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = T.ink;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.restore();
      hitBoxes.push({
        type: "items",
        x1: x,
        y1: y,
        x2: x + w,
        y2: y + h,
        kind: it.kind,
        items: [it],
      });
    });
  }

  // Spawn-only arrows (clear causal spawns only)
  if (state.scale === "duration" && state.showSpawn && !state.agentFilter) {
    for (const rel of run.relations ?? []) {
      if (rel.kind !== "spawn") continue;
      const relMs = dateValue(rel.time) - state.domainStart;
      if (!Number.isFinite(relMs) || relMs < state.winStart || relMs > state.winEnd) continue;
      const g1 = geom.find((g) => laneContains(g.ag, rel.fromAgentId));
      const g2 = geom.find((g) => laneContains(g.ag, rel.toAgentId));
      if (!g1 || !g2) continue;
      const x = xOf(relMs);
      const y1 = (g1.rowY.service ?? g1.rowY.model ?? g1.startY + headH) + subH / 2;
      const y2 = (g2.rowY.input ?? g2.rowY.model ?? g2.startY + headH) + subH / 2;
      ctx.save();
      ctx.strokeStyle = T.teal;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.bezierCurveTo(x + 14, y1 + 14, x - 14, y2 - 14, x, y2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = T.teal;
      ctx.beginPath();
      ctx.moveTo(x, y2);
      ctx.lineTo(x - 4, y2 - 6);
      ctx.lineTo(x + 4, y2 - 6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore(); // end track clip

  // Fast O(N) Canvas hit-testing for hover, tooltip, and click
  const findHit = (mx, my) => {
    for (let i = hitBoxes.length - 1; i >= 0; i--) {
      const b = hitBoxes[i];
      if (mx >= b.x1 && mx <= b.x2 && my >= b.y1 && my <= b.y2) return b;
    }
    return null;
  };

  let lastHit = null;
  canvas.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * totalW;
    const my = ((e.clientY - rect.top) / rect.height) * totalH;

    if (state.scale === "duration" && mx >= railW + 4 && mx <= totalW - 6) {
      crosshairEl.style.display = "block";
      crosshairEl.style.transform = `translateX(${mx.toFixed(1)}px)`;
      const ms =
        state.winStart +
        Math.max(0, Math.min(1, (mx - (railW + 8)) / (trackW - 16))) * winSpan;
      $("#cursor-readout").textContent =
        `${formatRel(ms)} · ${clock(state.domainStart + ms)}`;
    } else {
      crosshairEl.style.display = "none";
    }

    const hit = findHit(mx, my);
    canvas.style.cursor = hit
      ? "pointer"
      : isZoomed
        ? "grab"
        : "default";

    if (hit !== lastHit) {
      lastHit = hit;
      if (!hit || hit.type === "laneHeader") {
        setHovered(null);
        hideTooltip();
      } else if (hit.type === "bucket") {
        setHovered(null);
        showBucketTooltip(hit, e);
      } else if (hit.type === "landmark") {
        setHovered(null);
        showLandmarkTooltip(hit.landmark, e);
      } else if (hit.type === "items") {
        setHovered(hit.items.length === 1 ? hit.items[0].id : null);
        showTooltip(hit.items, hit.kind, e);
      }
    } else if (hit && hit.type !== "laneHeader") {
      moveTooltip(e);
    }
  });

  canvas.addEventListener("mouseleave", () => {
    lastHit = null;
    crosshairEl.style.display = "none";
    setHovered(null);
    hideTooltip();
    $("#cursor-readout").textContent =
      "Wheel to zoom · Drag or swipe to pan · W/S/A/D/0";
  });

  canvas.addEventListener("click", (e) => {
    if (swimlaneDragged) return;
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * totalW;
    const my = ((e.clientY - rect.top) / rect.height) * totalH;
    const hit = findHit(mx, my);
    if (!hit) return;
    hideTooltip();
    if (hit.type === "laneHeader") {
      if (hit.ag.memberGroup) {
        state.memberFilter = hit.ag.memberId;
        state.memberView = "instances";
        renderSummary();
        scheduleTimelineWindow();
      } else inspectAgent(hit.ag);
    } else if (hit.type === "bucket") {
      const pad = Math.max(15000, (hit.bucket.relE - hit.bucket.relS) * 1.2);
      setWindow(hit.bucket.relS - pad, hit.bucket.relE + pad, true);
    } else if (hit.type === "landmark") {
      const recId = hit.landmark.evidenceIds?.[0] ?? hit.landmark.id;
      locateRecord(recId).catch(showError);
    } else if (hit.type === "items") {
      if (hit.items.length > 1) {
        const s = hit.items[0].startedAt - state.domainStart;
        const end = hit.items[hit.items.length - 1].endedAt - state.domainStart;
        const pad = Math.max(2500, (end - s) * 0.45);
        setWindow(s - pad, end + pad, true);
      } else {
        inspectRecord(hit.items[0].evidenceId);
      }
    }
  });

  const foldedHint = !state.rawTracks && state.foldedCount > 0
    ? ` · ${state.foldedCount} WRAPPERS FOLDED`
    : "";
  if (densityMode) {
    $("#overlap-badge").textContent =
      `DENSITY VIEW · ${(activeProfile.totalEntries ?? run.timelineTotal ?? 0).toLocaleString()} ENTRIES · FULL COVERAGE`;
  } else {
    $("#overlap-badge").textContent =
      totalMerged > 0
        ? `${totalOverlaps} OVERLAPS · ${totalMerged} HISTOGRAM-GROUPED${foldedHint}`
        : `${totalOverlaps} OVERLAPS${foldedHint}`;
  }

  const page = state.timelinePage;
  $("#timeline-note").textContent = densityMode
    ? `Full-range density view (${(activeProfile.totalEntries ?? run.timelineTotal ?? 0).toLocaleString()} entries, wrappers folded). Click any density bar or diamond landmark to zoom into exact spans.`
    : (page?.truncated ?? run.spansTruncated)
    ? `Dense time window (${(page?.total ?? run.timelineTotal ?? run.total).toLocaleString()} entries). Zoom in for individual spans or toggle Raw tracks to inspect folded wrappers.`
    : !run.hasNative
      ? "Historical schema: Tools track plots archived Session toolResult timestamps alongside recorded Model and Service intervals."
      : state.foldedCount > 0 && !state.rawTracks
        ? `Showing deduplicated semantic tracks (${state.foldedCount} underlying tool/service wrappers folded). Enable Raw tracks to view all layers.`
        : "Execution, Model, Tool, Service and Input tracks use recorded Run boundaries directly.";
}

function showBucketTooltip(hit, e) {
  const tip = $("#tooltip");
  tip.replaceChildren();
  const { bucket, kind, agentLabel: agName } = hit;
  const head = element("div", "tip-head");
  head.append(
    element("span", `pill-badge ${bucket.errs > 0 ? "error" : kind}`, `${bucket.count} ${kind.toUpperCase()} IN SLICE`),
    element("span", "event-dur", `${formatRel(bucket.relS)} → ${formatRel(bucket.relE)}`),
  );
  tip.append(head);
  const details = [];
  if (bucket.activeMs > 0) details.push(`Active: ${duration(bucket.activeMs)}`);
  if (bucket.tokens > 0) details.push(`Tokens: ${bucket.tokens.toLocaleString()}`);
  if (bucket.errs > 0) details.push(`${bucket.errs} error / failed`);
  if (details.length) tip.append(element("div", "tip-detail", details.join(" · ")));
  const foot = element("div", "tip-foot");
  foot.append(element("span", "", agName), element("span", "", "CLICK TO ZOOM IN →"));
  tip.append(foot);
  tip.classList.add("visible");
  moveTooltip(e);
}

function showLandmarkTooltip(lm, e) {
  const tip = $("#tooltip");
  tip.replaceChildren();
  const err = isErrorStatus(lm.status);
  const head = element("div", "tip-head");
  head.append(
    element("span", `pill-badge ${err ? "error" : lm.kind}`, err ? `${lm.kind} · ${lm.status}` : "MILESTONE"),
    element("span", "event-dur", formatRel(dateValue(lm.time ?? lm.startedAt) - state.domainStart)),
  );
  tip.append(
    head,
    element("div", "tip-title", actionTitle(lm)),
    element("div", "tip-detail", `${agentLabel(lm.agentId)} · ${lm.candidate ?? lm.label ?? lm.status}`),
    element("div", "tip-action", "CLICK TO INSPECT & ZOOM →"),
  );
  tip.classList.add("visible");
  moveTooltip(e);
}

function showTooltip(items, kind, e) {
  const tip = $("#tooltip");
  tip.replaceChildren();
  const isCluster = items.length > 1;
  const head = element("div", "tip-head");
  if (isCluster) {
    const first = items[0];
    const last = items[items.length - 1];
    head.append(
      element("span", `pill-badge ${kind}`, `${items.length} SEQUENTIAL ${kind.toUpperCase()}S`),
      element("span", "event-dur", duration(last.endedAt - first.startedAt)),
    );
    const names = [...new Set(items.map((x) => x.label))].slice(0, 4).join(", ");
    const errCnt = items.filter((x) => x.isError).length;
    tip.append(
      head,
      element("div", "tip-detail", `Grouped at current zoom: ${names}${items.length > 4 ? "…" : ""}`),
    );
    if (errCnt) {
      const errEl = element("div", "tip-detail", `Includes ${errCnt} error / interrupted`);
      errEl.style.color = "var(--red)";
      tip.append(errEl);
    }
    tip.append(element("div", "tip-action", "SCROLL OR CLICK TO SEPARATE →"));
  } else {
    const it = items[0];
    head.append(
      element(
        "span",
        `pill-badge ${it.isError ? "error" : it.kind}`,
        `${it.kind}${it.isError ? " · " + it.status : ""}`,
      ),
      element(
        "span",
        "event-dur",
        it.isPoint ? "recorded ts" : duration(it.endedAt - it.startedAt),
      ),
    );
    const foot = element("div", "tip-foot");
    foot.append(
      element("span", "", agentLabel(it.agentId)),
      element(
        "span",
        "",
        `${formatRel(it.startedAt - state.domainStart)}${
          it.isPoint ? "" : " → " + formatRel(it.endedAt - state.domainStart)
        }`,
      ),
    );
    tip.append(
      head,
      element("div", "tip-title", it.label),
      element("div", "tip-detail", it.detail || it.status),
      foot,
    );
  }
  tip.classList.add("visible");
  moveTooltip(e);
}

function moveTooltip(e) {
  const tip = $("#tooltip");
  tip.style.left = `${Math.min(window.innerWidth - 336, e.clientX + 14)}px`;
  tip.style.top = `${Math.min(window.innerHeight - 140, e.clientY + 14)}px`;
}

function hideTooltip() {
  $("#tooltip").classList.remove("visible");
}

function setHovered(itemId) {
  state.hovered = itemId;
  for (const el of document.querySelectorAll(".sl-block[data-item-id]")) {
    el.classList.toggle("hovered", el.dataset.itemId === itemId);
  }
  for (const el of document.querySelectorAll("#timeline-events .event-row[data-item-id]")) {
    el.classList.toggle("hovered", el.dataset.itemId === itemId);
  }
}

function isSelectedTimelineItem(item) {
  return item.evidenceIds.includes(state.selected);
}

// ============================================================================
// WINDOW-SYNCED TRAJECTORY LIST (Below Swimlane)
// ============================================================================
function renderTrajectory() {
  const run = state.run;
  if (!run) return;
  const counts = {
    model: state.timelineItems.filter((i) => i.kind === "model").length,
    tool: state.timelineItems.filter((i) => i.kind === "tool").length,
    service: state.timelineItems.filter((i) => i.kind === "service").length,
    input: state.timelineItems.filter((i) => i.kind === "input").length,
    research: state.timelineItems.filter((i) => i.kind === "research").length,
    error: state.timelineItems.filter((i) => i.isError).length,
  };
  const pills = $("#track-filter-pills");
  pills.replaceChildren();
  const defs = [
    ["all", "All"],
    ["model", `Model (${counts.model})`],
    ["tool", `Tools (${counts.tool})`],
    ["service", `Service (${counts.service})`],
    ["input", `Input (${counts.input})`],
  ];
  if (counts.research) defs.push(["research", `Research (${counts.research})`]);
  if (counts.error) defs.push(["error", `Errors (${counts.error})`]);
  for (const [key, label] of defs) {
    const b = button(
      label,
      `seg-button${state.trackFilter === key ? " active" : ""}`,
      () => {
        state.trackFilter = key;
        saveNavigation();
        state.trajLimit = 60;
        renderTrajectory();
      },
    );
    if (key === "error") b.style.color = "var(--red)";
    pills.append(b);
  }

  const list = state.timelineItems.filter((it) => {
    if (state.agentFilter && it.agentId !== state.agentFilter) return false;
    if (state.memberFilter && state.run.agents.find(agent => agent.id === it.agentId)?.memberId !== state.memberFilter) return false;
    if (state.scale === "duration") {
      const s = it.startedAt - state.domainStart;
      const e = it.endedAt - state.domainStart;
      if (e < state.winStart || s > state.winEnd) return false;
    }
    if (state.trackFilter === "error" && !it.isError) return false;
    if (
      state.trackFilter !== "all" &&
      state.trackFilter !== "error" &&
      it.kind !== state.trackFilter
    ) {
      return false;
    }
    return true;
  });

  const slice = list.slice(0, state.trajLimit);
  $("#traj-summary").textContent =
    `Showing ${slice.length} of ${list.length} records in window`;

  const box = $("#timeline-events");
  box.replaceChildren();
  if (!slice.length) {
    box.append(
      element("div", "empty-state", "No records match the current window and filter."),
    );
  } else {
    const frag = document.createDocumentFragment();
    for (const it of slice) {
      const row = button(
        "",
        `event-row${isSelectedTimelineItem(it) ? " selected" : ""}`,
        () => inspectRecord(it.evidenceId),
      );
      row.dataset.itemId = it.id;
      const agWrap = element("span", "event-agent");
      const dot = element("span", "status-dot");
      dot.style.background = agentColor(it.agentId);
      agWrap.append(dot, element("span", "event-agent-text", agentLabel(it.agentId)));

      const labelWrap = element("span", "event-label");
      labelWrap.append(
        element("strong", "", it.label),
        element("span", "event-detail", it.detail ? ` · ${it.detail}` : ""),
      );
      labelWrap.title = `${it.label}${it.detail ? " · " + it.detail : ""}`;

      row.append(
        element("span", "event-time", formatRel(it.startedAt - state.domainStart)),
        agWrap,
        element("span", `pill-badge ${it.isError ? "error" : it.kind}`, it.kind),
        labelWrap,
        element(
          "span",
          "event-dur",
          it.isPoint ? "ts" : duration(it.endedAt - it.startedAt),
        ),
      );
      row.addEventListener("mouseenter", () => setHovered(it.id));
      row.addEventListener("mouseleave", () => setHovered(null));
      frag.append(row);
    }
    box.append(frag);
  }

  const remaining = list.length - state.trajLimit;
  $("#traj-more-wrap").hidden = remaining <= 0;
  if (remaining > 0) {
    $("#traj-more").textContent = `Load more (${remaining} remaining)`;
  }
}

function renderTimelineArea() {
  $("#zoom-group").hidden = state.scale !== "duration";
  buildMinimapBase();
  renderSwimlane();
  renderTrajectory();
}

// ============================================================================
// FULL-RUN METADATA SEARCH & TIME-WINDOW NAVIGATION
// ============================================================================
async function loadTimelineSearch(cursor = 0) {
  const generation = state.generation;
  const request = ++state.searchGeneration;
  const query = state.timelineSearch.trim();
  if (!state.run || !query) {
    state.searchPage = null;
    renderTimelineSearch();
    return;
  }
  const params = new URLSearchParams({ query, limit: "25" });
  if (cursor) params.set("cursor", String(cursor));
  if (state.agentFilter) params.set("agentId", state.agentFilter);
  if (state.memberFilter) params.set("memberId", state.memberFilter);
  const page = await api(runPath(`/events?${params}`));
  if (generation !== state.generation || request !== state.searchGeneration) return;
  state.searchPage = page;
  state.searchCursor = cursor;
  renderTimelineSearch();
  saveNavigation();
}

function renderTimelineSearch() {
  const panel = $("#timeline-search-results");
  panel.hidden = !state.timelineSearch.trim();
  const list = $("#timeline-search-list");
  list.replaceChildren();
  if (panel.hidden) return;
  const page = state.searchPage;
  $("#timeline-search-summary").textContent = page
    ? `${page.total.toLocaleString()} matching records across the Run${state.agentFilter ? " for this Agent" : ""} · select a record to locate its time and evidence`
    : "Searching the full Run…";
  for (const event of page?.events ?? []) {
    const label = actionTitle(event);
    const row = button("", "event-row", () => locateRecord(event.id).catch(showError));
    row.dataset.recordId = event.id;
    row.append(
      element("span", "event-time", clock(event.time ?? event.startedAt)),
      element("span", "event-agent", agentLabel(event.agentId)),
      element("span", `pill-badge ${event.kind}`, event.kind),
      element("strong", "event-label", label),
      element("span", "event-dur", "Locate ↗"),
    );
    list.append(row);
  }
  if (page && !page.events.length) list.append(element("div", "empty-state", "No recorded names or IDs match this search."));
  $("#timeline-search-previous").disabled = !page || !state.searchHistory.length;
  $("#timeline-search-next").disabled = !page?.hasMore;
}

// ============================================================================
// EVENTS TAB (Server-paginated Raw Ledger)
// ============================================================================
function hasEventFilters() {
  return state.memberFilter || $("#agent-filter").value || $("#type-filter").value ||
    $("#event-search").value.trim() || $("#attention-filter").checked;
}

async function loadPage(cursor) {
  const generation = state.generation;
  const pageGeneration = ++state.pageGeneration;
  const params = new URLSearchParams({ limit: "250" });
  if (cursor) params.set("cursor", String(cursor));
  if (state.memberFilter) params.set("memberId", state.memberFilter);
  if ($("#agent-filter").value) params.set("agentId", $("#agent-filter").value);
  if ($("#type-filter").value) params.set("type", $("#type-filter").value);
  if ($("#event-search").value.trim()) params.set("query", $("#event-search").value.trim());
  if ($("#attention-filter").checked) params.set("attention", "1");
  const result = await api(runPath(`/events?${params}`));
  if (
    generation !== state.generation ||
    pageGeneration !== state.pageGeneration
  ) {
    return;
  }
  state.events = result.events;
  state.cursor = cursor;
  state.nextCursor = result.cursor;
  state.hasMore = result.hasMore;
  state.total = result.total;
  state.runTotal = result.runTotal ?? result.total;
  renderEvents();
  saveNavigation();
}

function eventKind(event) {
  return event.kind ?? event.type?.split(".")[0] ?? "event";
}

function renderEvents() {
  const visible = state.events;
  const container = $("#events");
  container.replaceChildren();
  for (const event of visible) {
    const kind = eventKind(event);
    const err = isErrorStatus(event.status);
    const row = button(
      "",
      `event-row${event.id === state.selected ? " selected" : ""}`,
      () => inspectRecord(event.id),
    );
    const agWrap = element("span", "event-agent");
    const dot = element("span", "status-dot");
    dot.style.background = agentColor(event.agentId);
    agWrap.append(dot, element("span", "event-agent-text", agentLabel(event.agentId)));

    const labelWrap = element("span", "event-label");
    labelWrap.append(
      element("strong", "", actionTitle(event)),
      element(
        "span",
        "event-detail",
        event.status && event.status !== "recorded" ? ` · ${statusLabel(event.status)}` : "",
      ),
    );
    row.append(
      element("span", "event-time", clock(event.time ?? event.startedAt)),
      agWrap,
      element("span", `pill-badge ${err ? "error" : kind}`, kind),
      labelWrap,
      element("span", "event-dur", "↗"),
    );
    container.append(row);
  }
  if (!visible.length) {
    container.append(
      element("div", "empty-state", "No events match this Run search and filter."),
    );
  }
  $("#page-info").textContent =
    `${visible.length} shown · ${state.total.toLocaleString()} matching records`;
  $("#pagination-info").textContent =
    `${state.events.length} on page · ${state.total.toLocaleString()} matching · ${state.runTotal.toLocaleString()} in Run`;
  $("#previous").disabled = !state.history.length;
  $("#next").disabled = !state.hasMore;
}

// ============================================================================
// COLLABORATION & FILES TABS
// ============================================================================
function relationParticipant(relation, side) {
  const agentId = relation[`${side}AgentId`];
  const memberId = relation[`${side}MemberId`];
  const member = state.run.members?.find(item => item.id === memberId);
  return agentId ? agentLabel(agentId) : readableName(member?.label, "Run");
}

function deriveServiceFlow(run) {
  if (run?.serviceFlow && (run.serviceFlow.inbound?.length || run.serviceFlow.outbound?.length)) {
    return run.serviceFlow;
  }
  const inMap = new Map();
  const outMap = new Map();
  let totalCalls = 0;
  const addEdge = (from, service, to, toKind, err) => {
    totalCalls++;
    const ik = `${from}\0${service}`;
    const ir = inMap.get(ik) ?? { from, service, count: 0, errors: 0 };
    ir.count++;
    if (err) ir.errors++;
    inMap.set(ik, ir);
    const ok = `${service}\0${to}`;
    const or = outMap.get(ok) ?? { service, to, toKind, count: 0, errors: 0 };
    or.count++;
    if (err) or.errors++;
    outMap.set(ok, or);
  };
  const relTargets = new Map();
  for (const rel of run?.relations ?? []) {
    for (const eid of rel.evidenceIds ?? []) {
      if (rel.toAgentId) relTargets.set(eid, rel.toAgentId);
    }
  }
  const handled = new Set();
  for (const sp of run?.spans ?? []) {
    if (sp.kind !== "service" || !sp.agentId) continue;
    const service = sp.label || "service";
    let target = null;
    for (const eid of sp.evidenceIds ?? []) {
      if (relTargets.has(eid)) { target = relTargets.get(eid); handled.add(eid); break; }
    }
    const rootSvc = service.split(".")[0] || service;
    addEdge(sp.agentId, service, target ?? `endpoint:${rootSvc}`, target ? "agent" : "endpoint", isErrorStatus(sp.status));
  }
  for (const rel of run?.relations ?? []) {
    if (!rel.fromAgentId || !rel.toAgentId) continue;
    if ((rel.evidenceIds ?? []).some(eid => handled.has(eid))) continue;
    addEdge(rel.fromAgentId, `collaboration.${rel.kind || "handoff"}`, rel.toAgentId, "agent", false);
  }
  return {
    totalCalls,
    inbound: [...inMap.values()].sort((a, b) => b.count - a.count),
    outbound: [...outMap.values()].sort((a, b) => b.count - a.count),
  };
}

function renderServiceSankey(run, flow) {
  const card = element("section", "relation-card sankey-card");
  const head = element("div", "sankey-head");
  const titleWrap = element("div", "");
  titleWrap.append(
    element("h2", "", "Service call flow"),
    element("p", "muted", "Calling agents (left) → Services (center) → Receiving agents & shared endpoints (right). Click a service to filter events, or an agent to inspect its config."),
  );
  const readout = element("span", "sankey-readout muted", `${flow.totalCalls.toLocaleString()} total service calls`);
  head.append(titleWrap, readout);
  card.append(head);

  if (!flow.inbound.length) {
    card.append(element("div", "empty-state", "No service calls or causal handoffs were recorded in this Run."));
    return card;
  }

  // Build ordered node lists for the 3 columns
  const leftTotals = new Map();
  const midTotals = new Map();
  const rightTotals = new Map();
  const rightKinds = new Map();
  for (const e of flow.inbound) {
    leftTotals.set(e.from, (leftTotals.get(e.from) ?? 0) + e.count);
    midTotals.set(e.service, (midTotals.get(e.service) ?? 0) + e.count);
  }
  for (const e of flow.outbound) {
    rightTotals.set(e.to, (rightTotals.get(e.to) ?? 0) + e.count);
    rightKinds.set(e.to, e.toKind);
  }

  const leftIds = [...leftTotals.keys()].sort((a, b) => (leftTotals.get(b) - leftTotals.get(a)) || agentLabel(a).localeCompare(agentLabel(b)));
  const midIds = [...midTotals.keys()].sort((a, b) => (midTotals.get(b) - midTotals.get(a)) || a.localeCompare(b));
  const rightIds = [...rightTotals.keys()].sort((a, b) => {
    const ka = rightKinds.get(a) === "agent" ? 0 : 1;
    const kb = rightKinds.get(b) === "agent" ? 0 : 1;
    return ka - kb || (rightTotals.get(b) - rightTotals.get(a));
  });

  const W = 960;
  const topPad = 34;
  const botPad = 18;
  const nodeW = 14;
  const gap = 12;
  const minNodeH = 22;
  const colX = { left: 168, mid: 473, right: 778 };

  const maxRows = Math.max(leftIds.length, midIds.length, rightIds.length);
  const availH = Math.max(220, maxRows * 38 + 40);
  const totalH = topPad + availH + botPad;

  const layoutColumn = (ids, totals) => {
    const sum = Math.max(1, [...totals.values()].reduce((a, b) => a + b, 0));
    const usable = Math.max(60, availH - gap * Math.max(0, ids.length - 1));
    const rawHeights = ids.map(id => Math.max(minNodeH, (totals.get(id) / sum) * usable));
    const rawSum = rawHeights.reduce((a, b) => a + b, 0);
    const scale = rawSum > usable ? usable / rawSum : 1;
    const heights = rawHeights.map(h => Math.max(14, h * scale));
    const usedH = heights.reduce((a, b) => a + b, 0) + gap * Math.max(0, ids.length - 1);
    let y = topPad + Math.max(0, (availH - usedH) / 2);
    const map = new Map();
    ids.forEach((id, i) => {
      const h = heights[i];
      map.set(id, { id, y, h, total: totals.get(id), outOffset: 0, inOffset: 0 });
      y += h + gap;
    });
    return map;
  };

  const leftNodes = layoutColumn(leftIds, leftTotals);
  const midNodes = layoutColumn(midIds, midTotals);
  const rightNodes = layoutColumn(rightIds, rightTotals);

  const svg = svgEl("svg", {
    class: "sankey-svg",
    viewBox: `0 0 ${W} ${totalH}`,
    width: "100%",
    role: "img",
    "aria-label": "Service call flow Sankey diagram",
  });

  // Column headers
  for (const [text, x, anchor] of [
    ["CALLING AGENTS", colX.left + nodeW, "end"],
    ["SERVICES", colX.mid + nodeW / 2, "middle"],
    ["RECEIVING AGENTS / ENDPOINTS", colX.right, "start"],
  ]) {
    svg.append(svgEl("text", {
      x, y: 16, "text-anchor": anchor,
      fill: "var(--muted)", "font-family": "var(--font-pixel)", "font-size": 9,
    }, text));
  }

  const ribbonsG = svgEl("g", { class: "sankey-ribbons" });
  const nodesG = svgEl("g", { class: "sankey-nodes" });
  const ribbonEls = [];

  const ribbonPath = (x0, y0, h0, x1, y1, h1) => {
    const cx = (x0 + x1) / 2;
    return [
      `M ${x0} ${y0}`,
      `C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`,
      `L ${x1} ${y1 + h1}`,
      `C ${cx} ${y1 + h1}, ${cx} ${y0 + h0}, ${x0} ${y0 + h0}`,
      "Z",
    ].join(" ");
  };

  const setHighlight = (predicate, labelText) => {
    for (const r of ribbonEls) {
      const match = !predicate || predicate(r.meta);
      r.el.style.opacity = predicate ? (match ? "0.82" : "0.1") : "0.42";
    }
    readout.textContent = labelText ?? `${flow.totalCalls.toLocaleString()} total service calls`;
  };

  // Inbound ribbons: Calling Agent -> Service
  const sortedIn = [...flow.inbound].sort((a, b) => (leftNodes.get(a.from).y - leftNodes.get(b.from).y) || (midNodes.get(a.service).y - midNodes.get(b.service).y));
  for (const e of sortedIn) {
    const src = leftNodes.get(e.from);
    const dst = midNodes.get(e.service);
    const h0 = Math.max(1.5, (e.count / src.total) * src.h);
    const h1 = Math.max(1.5, (e.count / dst.total) * dst.h);
    const y0 = src.y + src.outOffset;
    const y1 = dst.y + dst.inOffset;
    src.outOffset += h0;
    dst.inOffset += h1;

    const path = svgEl("path", {
      d: ribbonPath(colX.left + nodeW, y0, h0, colX.mid, y1, h1),
      fill: e.errors > 0 ? "var(--red)" : agentColor(e.from),
      style: "opacity:0.42; transition:opacity 120ms ease; cursor:pointer;",
    });
    const meta = { side: "in", from: e.from, service: e.service, count: e.count, errors: e.errors };
    path.addEventListener("mouseenter", () =>
      setHighlight(m => m === meta, `${agentLabel(e.from)} → ${e.service} · ${e.count} call${e.count === 1 ? "" : "s"}${e.errors ? ` (${e.errors} err)` : ""}`));
    path.addEventListener("mouseleave", () => setHighlight(null));
    path.addEventListener("click", () => filterEventsByService(e.service, e.from));
    ribbonsG.append(path);
    ribbonEls.push({ el: path, meta });
  }

  // Outbound ribbons: Service -> Receiving Agent / Endpoint
  const sortedOut = [...flow.outbound].sort((a, b) => (midNodes.get(a.service).y - midNodes.get(b.service).y) || (rightNodes.get(a.to).y - rightNodes.get(b.to).y));
  for (const e of sortedOut) {
    const src = midNodes.get(e.service);
    const dst = rightNodes.get(e.to);
    const h0 = Math.max(1.5, (e.count / src.total) * src.h);
    const h1 = Math.max(1.5, (e.count / dst.total) * dst.h);
    const y0 = src.y + src.outOffset;
    const y1 = dst.y + dst.inOffset;
    src.outOffset += h0;
    dst.inOffset += h1;

    const toLabel = e.toKind === "agent" ? agentLabel(e.to) : `Shared · ${e.to.replace(/^endpoint:/, "")}`;
    const path = svgEl("path", {
      d: ribbonPath(colX.mid + nodeW, y0, h0, colX.right, y1, h1),
      fill: e.errors > 0 ? "var(--red)" : e.toKind === "agent" ? agentColor(e.to) : "var(--teal)",
      style: "opacity:0.42; transition:opacity 120ms ease; cursor:pointer;",
    });
    const meta = { side: "out", service: e.service, to: e.to, count: e.count, errors: e.errors };
    path.addEventListener("mouseenter", () =>
      setHighlight(m => m === meta, `${e.service} → ${toLabel} · ${e.count} call${e.count === 1 ? "" : "s"}${e.errors ? ` (${e.errors} err)` : ""}`));
    path.addEventListener("mouseleave", () => setHighlight(null));
    path.addEventListener("click", () => filterEventsByService(e.service));
    ribbonsG.append(path);
    ribbonEls.push({ el: path, meta });
  }

  const filterEventsByService = (serviceName, agentId = "") => {
    $("#type-filter").value = "service";
    $("#event-search").value = serviceName;
    $("#attention-filter").checked = false;
    $("#agent-filter").value = agentId;
    state.history = [];
    switchView("events", false);
    loadPage(0).catch(showError);
  };

  // Draw Left Column Nodes (Calling Agents)
  for (const node of leftNodes.values()) {
    const g = svgEl("g", { style: "cursor:pointer;" });
    g.append(
      svgEl("rect", { x: colX.left, y: node.y, width: nodeW, height: node.h, rx: 3, fill: agentColor(node.id) }),
      svgEl("text", {
        x: colX.left - 8, y: node.y + node.h / 2 + 3.5, "text-anchor": "end",
        fill: "var(--ink)", "font-family": "var(--font-mono)", "font-size": 11, "font-weight": 700,
      }, `${agentLabel(node.id)} (${node.total})`),
    );
    g.addEventListener("mouseenter", () => setHighlight(m => m.from === node.id, `${agentLabel(node.id)} made ${node.total} service calls`));
    g.addEventListener("mouseleave", () => setHighlight(null));
    g.addEventListener("click", () => {
      const ag = (run.agents ?? []).find(a => a.id === node.id);
      if (ag) inspectAgent(ag);
    });
    nodesG.append(g);
  }

  // Draw Middle Column Nodes (Services)
  for (const node of midNodes.values()) {
    const g = svgEl("g", { style: "cursor:pointer;" });
    g.append(
      svgEl("rect", { x: colX.mid, y: node.y, width: nodeW, height: node.h, rx: 3, fill: "var(--teal)" }),
      svgEl("text", {
        x: colX.mid + nodeW / 2, y: node.y - 4, "text-anchor": "middle",
        fill: "var(--ink)", "font-family": "var(--font-mono)", "font-size": 10, "font-weight": 600,
      }, `${node.id} (${node.total})`),
    );
    g.addEventListener("mouseenter", () => setHighlight(m => m.service === node.id, `${node.id} · ${node.total} calls`));
    g.addEventListener("mouseleave", () => setHighlight(null));
    g.addEventListener("click", () => filterEventsByService(node.id));
    nodesG.append(g);
  }

  // Draw Right Column Nodes (Receiving Agents & Shared Endpoints)
  for (const node of rightNodes.values()) {
    const isAg = rightKinds.get(node.id) === "agent";
    const label = isAg ? agentLabel(node.id) : `Shared · ${node.id.replace(/^endpoint:/, "")}`;
    const g = svgEl("g", { style: isAg ? "cursor:pointer;" : "cursor:default;" });
    g.append(
      svgEl("rect", {
        x: colX.right, y: node.y, width: nodeW, height: node.h, rx: 3,
        fill: isAg ? agentColor(node.id) : "var(--muted)",
      }),
      svgEl("text", {
        x: colX.right + nodeW + 8, y: node.y + node.h / 2 + 3.5, "text-anchor": "start",
        fill: isAg ? "var(--ink)" : "var(--secondary)", "font-family": "var(--font-mono)", "font-size": 11, "font-weight": isAg ? 700 : 500,
      }, `${label} (${node.total})`),
    );
    g.addEventListener("mouseenter", () => setHighlight(m => m.to === node.id, `${label} received ${node.total} calls`));
    g.addEventListener("mouseleave", () => setHighlight(null));
    if (isAg) {
      g.addEventListener("click", () => {
        const ag = (run.agents ?? []).find(a => a.id === node.id);
        if (ag) inspectAgent(ag);
      });
    }
    nodesG.append(g);
  }

  svg.append(ribbonsG, nodesG);
  const wrap = element("div", "sankey-wrap");
  wrap.append(svg);
  card.append(wrap);
  return card;
}

function renderAgentConfigGrid(run) {
  const agents = run?.agents ?? [];
  if (!agents.length) return null;
  const section = element("section", "relation-card agent-config-section");
  const backend = run.configuration?.backend;
  const runtimeBits = [
    backend?.type,
    backend?.cpu ? `${backend.cpu} CPU` : "",
    backend?.memory,
    backend?.network ? `net:${backend.network}` : "",
  ].filter(Boolean).join(" · ");

  const head = element("div", "sankey-head");
  const titleWrap = element("div", "");
  titleWrap.append(
    element("h2", "", `Agents, tools & service permissions (${agents.length})`),
    element("p", "muted", runtimeBits ? `Runtime sandbox: ${runtimeBits}` : "Recorded agent profiles, observed tools, and service capabilities."),
  );
  head.append(titleWrap);
  section.append(head);

  const grid = element("div", "agent-config-grid");
  for (const ag of agents) {
    const card = element("article", "agent-config-card");
    const top = element("div", "agent-config-top");
    const nameWrap = element("div", "agent-config-name");
    const dot = element("span", "status-dot");
    dot.style.background = agentColor(ag.id);
    nameWrap.append(dot, element("strong", "", agentName(ag)));
    top.append(nameWrap, element("span", "pill-badge service", ag.profile ?? "agent"));
    card.append(top);

    const prof = ag.profileDefinition ?? run.configuration?.profiles?.[ag.profile];
    const modelName = ag.model ?? prof?.model ?? run.outcome?.result?.model;
    const services = [
      ...new Set([
        ...(Array.isArray(prof?.services) ? prof.services : Object.keys(prof?.services ?? {})),
        ...(ag.observedServices ?? []),
      ]),
    ];
    const tools = [
      ...new Set([
        ...(Array.isArray(prof?.tools) ? prof.tools : []),
        ...(ag.observedTools ?? []),
      ]),
    ];

    const metaRows = [
      ["Model", modelName],
      ["Status", [ag.execution, ag.cleanup ? `cleanup: ${ag.cleanup}` : ""].filter(Boolean).join(" · ")],
    ];
    appendMetadata(card, metaRows);

    if (services.length) {
      const row = element("div", "cap-row");
      row.append(element("span", "cap-label", "Services"));
      const pills = element("div", "cap-pills");
      for (const s of services) pills.append(element("span", "pill-badge service", s));
      row.append(pills);
      card.append(row);
    }
    if (tools.length) {
      const row = element("div", "cap-row");
      row.append(element("span", "cap-label", "Tools"));
      const pills = element("div", "cap-pills");
      for (const t of tools) pills.append(element("span", "pill-badge tool", t));
      row.append(pills);
      card.append(row);
    }
    if (prof?.instructions || prof?.systemPrompt || prof?.command) {
      const cmd = prof.command ?? prof.instructions ?? prof.systemPrompt;
      const preview = typeof cmd === "string" ? cmd.slice(0, 140) : pretty(cmd).slice(0, 140);
      card.append(element("p", "muted cap-preview", `Initial config: ${preview}${preview.length >= 140 ? "…" : ""}`));
    }

    card.append(button("Inspect config & records ↗", "button", () => inspectAgent(ag)));
    grid.append(card);
  }
  section.append(grid);
  return section;
}

function renderRelations() {
  const root = $("#relations");
  root.replaceChildren();
  const flow = deriveServiceFlow(state.run);
  root.append(renderServiceSankey(state.run, flow));
  const agentGrid = renderAgentConfigGrid(state.run);
  if (agentGrid) root.append(agentGrid);

  for (const member of state.run.members ?? []) {
    const group = element("details", "relation-card");
    group.open = state.memberFilter === member.id;
    const heading = element("summary", "relation-top", `${readableName(member.label, "Member")} · ${member.instances.length} instances`);
    group.append(heading);
    for (const instance of member.instances) {
      const row = element("div", "inspector-section");
      row.append(button(agentLabel(instance.agentId), "file-row", () => {
        state.agentFilter = instance.agentId;
        scheduleTimelineWindow();
        switchView("timeline");
        renderSummary();
        inspectAgent(state.run.agents.find(agent => agent.id === instance.agentId));
      }));
      appendMetadata(row, [["Created", instance.createdAt ?? "Not recorded"], ["Replaced", instance.replacedAt ?? "Not recorded"], ["Reason", instance.reason ?? "Unknown"], ["Evidence records", instance.evidenceIds?.length]]);
      for (const id of instance.evidenceIds ?? []) row.append(button("Open instance evidence ↗", "file-row", () => inspectRecord(id)));
      group.append(row);
    }
    root.append(group);
  }
  for (const relation of state.run.relations ?? []) {
    const card = element("article", "relation-card");
    const top = element("div", "relation-top");
    const route = element("div", "relation-route");
    route.append(
      element(
        "span",
        `pill-badge ${relation.kind === "spawn" ? "service" : "input"}`,
        relation.kind,
      ),
      element("span", "", relation.explicit ? relationParticipant(relation, "from") : agentLabel(relation.fromAgentId)),
      element("span", "relation-arrow", "→"),
      element("span", "", relation.explicit ? relationParticipant(relation, "to") : agentLabel(relation.toAgentId)),
    );
    const timeWrap = element("span", "event-time", clock(relation.time));
    top.append(route, timeWrap);

    const links = element("div", "evidence-links");
    links.append(
      button("Inspect handoff ↗", "button button-primary", () =>
        inspectRelation(relation),
      ),
    );
    for (const [index, id] of (relation.evidenceIds ?? []).entries()) {
      const label =
        relation.evidenceLabels?.[index] ?? `Evidence ${index + 1}`;
      links.append(button(label, "button", () => inspectRecord(id)));
    }
    const relTime = dateValue(relation.time);
    if (Number.isFinite(relTime)) {
      links.append(
        button("Zoom timeline ↗", "button", () => {
          switchView("timeline");
          const relMs = relTime - state.domainStart;
          setWindow(relMs - 15000, relMs + 30000, true);
        }),
      );
    }
    card.append(top, links);
    root.append(card);
  }
  if (!root.childElementCount) {
    const empty = element(
      "div",
      "blueprint-frame empty-state",
      "No causal handoffs are recorded for this Run. Generic Service calls remain available on Timeline and Events.",
    );
    root.append(empty);
  }
}

function renderAttention() {
  const root = $("#attention");
  if (!root) return;
  root.replaceChildren();
  if (!(state.run.attention?.length)) return;
  const group = element("details", "relation-card");
  group.append(element("summary", "relation-top", `${state.run.attentionTotal ?? state.run.attention.length} failed or unknown records`));
  for (const event of state.run.attention) group.append(button(`${agentLabel(event.agentId)} · ${event.label} · ${event.status}`, "file-row", () => locateRecord(event.id).catch(showError)));
  group.append(button("View all failed or unknown records", "button", () => {
    clearTimeout(eventSearchTimer);
    state.memberFilter = "";
    state.agentFilter = "";
    $("#agent-filter").value = "";
    $("#type-filter").value = "";
    $("#event-search").value = "";
    $("#attention-filter").checked = true;
    state.history = [];
    state.cursor = 0;
    renderSummary();
    scheduleTimelineWindow();
    switchView("events");
    loadPage(0).catch(showError);
  }));
  root.append(group);
}

function renderFiles() {
  const outcome = $("#outcome");
  outcome.replaceChildren();
  const heading = element("div", "panel-heading");
  heading.append(
    element("h2", "", "Business result"),
    element("span", `pill-badge ${statusClass(state.run.outcome) === "bad" ? "error" : "service"}`, statusLabel(state.run.outcome)),
  );
  const publicResult = replayInfo(state.run)?.result;
  outcome.append(heading);
  if (publicResult) outcome.append(element("p", "result-description", publicResult));
  else outcome.append(element("pre", "outcome-body", pretty(state.run.outcome)));

  const technical = element("details", "technical-details");
  technical.append(element("summary", "", "Recorded verification and export"));
  if (publicResult) technical.append(rawSection("Recorded result", state.run.outcome));
  technical.append(rawSection("Recorded verification", state.run.verification ?? "Not recorded", "verification"),
    rawSection("Pending cleanup resources", state.run.pendingResources ?? "Not recorded", "cleanup"),
    rawSection("Export status", state.run.export ?? "Not recorded", "export"));
  outcome.append(technical);

  const files = $("#files");
  files.replaceChildren();
  const extraFiles = element("details", "technical-details");
  extraFiles.append(element("summary", "", "Runtime evidence and other files"));
  for (const file of state.run.files ?? []) {
    const identity = typeof file.sha256 === "string" && /^[a-f0-9]{64}$/i.test(file.sha256)
      ? `sha256:${file.sha256.toLowerCase()}` : undefined;
    const row = button("", "file-row", () => inspectFile(file.path, 0, false, identity));
    row.dataset.filePath = file.path;
    row.append(
      element("span", "", fileTitle(file)),
      element("span", "muted", file.bytes != null ? `${file.bytes.toLocaleString()} B ↗` : "↗"),
    );
    if (state.run.replay || file.path === "report.md" || state.run.kind === "harness") files.append(row);
    else extraFiles.append(row);
  }
  if (extraFiles.childElementCount > 1) files.append(extraFiles);
  if (!files.childElementCount) files.append(element("div", "empty-state", "No archived files were found."));
}

// ============================================================================
// SLIDE-OVER EVIDENCE INSPECTOR (Structured + Raw JSON)
// ============================================================================
function openInspector() {
  $("#inspector").hidden = false;
  $("#ins-mode-struct").classList.toggle("active", state.inspectorMode === "struct");
  $("#ins-mode-raw").classList.toggle("active", state.inspectorMode === "raw");
}

function closeInspector() {
  ++state.inspectorGeneration;
  state.selected = null;
  state.inspection = null;
  saveNavigation();
  $("#inspector").hidden = true;
  if (state.run?.kind === "harness") return;
  renderSwimlane();
  renderTrajectory();
  renderEvents();
}

function inspectorSection(title) {
  const section = element("section", "inspector-section");
  section.append(element("h4", "", title));
  return section;
}

function appendMetadata(container, values) {
  const list = element("dl", "inspector-data");
  for (const [label, value] of values) {
    if (value === undefined || value === null || value === "") continue;
    list.append(element("dt", "", label), element("dd", "", pretty(value)));
  }
  container.append(list);
}

function rawSection(title, value, reportAction) {
  const section = inspectorSection(title);
  const heading = section.firstChild;
  const toolbar = element("div", "raw-toolbar");
  const text = element("pre", "", pretty(value));
  const copy = button("Copy", "button", async () => {
    try {
      await navigator.clipboard.writeText(text.textContent);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1200);
    } catch {
      copy.textContent = "Copy unavailable";
    }
  });
  if (reportAction) copy.dataset.reportAction = reportAction;
  toolbar.append(heading, copy);
  section.append(toolbar, text);
  return section;
}

function requestEvidence(record) {
  const payload = record?.after ?? record?.before;
  if (!payload || typeof payload !== "object") return null;
  const input = Object.hasOwn(payload, "messages") ? payload.messages : payload.input;
  const cards = [];
  for (const item of typeof input === "string" ? [{ role: "user", content: input }] : Array.isArray(input) ? input : []) {
    if (item?.type === "function_call") cards.push({ role: `TOOL CALL · ${item.name ?? "fn"}`, text: pretty(item.arguments), highlight: false });
    else if (item?.type === "function_call_output") cards.push({ role: "TOOL RESULT", text: pretty(item.output), highlight: false });
    else {
      const content = item?.content;
      const text = typeof content === "string" ? content : Array.isArray(content)
        ? content.map(block => typeof block?.text === "string" ? block.text : pretty(block)).join("\n") : pretty(item);
      let role = String(item?.role ?? item?.type ?? "content block").toUpperCase();
      let highlight = false;
      try {
        const envelope = JSON.parse(text);
        if (envelope?.id && ["message", "result"].includes(envelope.kind) && typeof envelope.from === "string") {
          highlight = true;
          role = `COLLABORATION ${envelope.kind.toUpperCase()} · FROM ${envelope.from}`;
        }
      } catch { /* Ordinary text or a non-text content block. */ }
      cards.push({ role, text, highlight });
    }
  }
  const changes = [];
  function compare(before, after, path, depth) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (depth < 8 && before && after && typeof before === "object" && typeof after === "object" && !Array.isArray(before) && !Array.isArray(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) compare(before[key], after[key], `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, depth + 1);
    } else changes.push({ path: path || "/", ...(before === undefined ? { beforeMissing: true } : { before }), ...(after === undefined ? { afterMissing: true } : { after }) });
  }
  if (record.before && record.after) compare(record.before, record.after, "", 0);
  return { protocol: Object.hasOwn(payload, "messages") ? "Chat Completions" : "Responses", model: payload.model,
    instructions: payload.instructions, input, reasoning: payload.reasoning ?? payload.reasoning_effort,
    tools: payload.tools, tokenLimits: Object.fromEntries(["max_output_tokens", "max_completion_tokens", "max_tokens"].filter(key => Object.hasOwn(payload, key)).map(key => [key, payload[key]])),
    messages: cards, changes };
}

function contextMatchesSection(contextMatches) {
  const section = inspectorSection(
    `Actual model context (${contextMatches.length})`,
  );
  const renderList = (limit) => {
    while (section.children.length > 1) section.lastChild.remove();
    const visible = contextMatches.slice(0, limit);
    for (const [idx, match] of visible.entries()) {
      const prefix = idx === 0 ? "First match · " : "";
      const btn = button(
        `${prefix}${clock(match.startedAt)} · ${match.requestId} ↗`,
        idx === 0 ? "button button-primary" : "file-row",
        () => inspectRecord(match.recordId),
      );
      btn.style.marginBottom = "6px";
      section.append(btn);
    }
    if (contextMatches.length > limit) {
      const more = button(
        `Show all ${contextMatches.length} model requests`,
        "button",
        () => renderList(contextMatches.length),
      );
      section.append(more);
    }
  };
  renderList(5);
  return section;
}

function stateValue(value, pointer) {
  if (pointer === "") return value;
  if (typeof pointer !== "string" || !pointer.startsWith("/")) return undefined;
  for (const key of pointer.slice(1).split("/").map(part => part.replaceAll("~1", "/").replaceAll("~0", "~"))) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

function serviceStateSections(snapshots) {
  if (!snapshots?.length) return [rawSection("Service state", "Not provided")];
  return snapshots.map(snapshot => {
    const section = inspectorSection(`Service state · ${snapshot.serviceId}`);
    appendMetadata(section, [
      ["Instance", snapshot.instanceId ?? "Not provided"],
      ["Export status", snapshot.status],
      ["Export started", snapshot.exportStartedAt ?? "Not recorded"],
      ["Export ended", snapshot.exportEndedAt ?? "Not recorded"],
      ["Service captured at", snapshot.metadata?.capturedAt ?? "Not provided"],
      ["Business revision", snapshot.metadata?.revision ?? "Not provided"],
    ]);
    section.append(element("p", "muted", "Recorded close or retirement snapshot. Its export window is separate from the selected call."));
    if (typeof snapshot.metadata?.description === "string") section.append(element("p", "", snapshot.metadata.description));
    const presentation = snapshot.metadata?.presentation;
    const summaries = Array.isArray(presentation?.summary) ? presentation.summary.slice(0, 8) : [];
    appendMetadata(section, summaries.filter(item => typeof item?.label === "string").map(item =>
      [item.label, pretty(stateValue(snapshot.state, item.path) ?? "Not provided")]));
    for (const table of (Array.isArray(presentation?.tables) ? presentation.tables : []).slice(0, 4)) {
      const rows = stateValue(snapshot.state, table?.path);
      if (!Array.isArray(rows) || !Array.isArray(table?.columns)) continue;
      const columns = table.columns.filter(column => typeof column?.label === "string").slice(0, 10);
      const grid = element("table", "service-state-table");
      const header = element("tr");
      for (const column of columns) header.append(element("th", "", column.label));
      const head = element("thead"); head.append(header); grid.append(head);
      const body = element("tbody");
      for (const row of rows.slice(0, 100)) {
        const entry = element("tr");
        for (const column of columns) entry.append(element("td", "", pretty(stateValue(row, column.path) ?? "Not provided")));
        body.append(entry);
      }
      grid.append(body);
      if (typeof table.title === "string") section.append(element("h4", "", table.title));
      section.append(grid);
      if (rows.length > 100) section.append(element("p", "muted", "First 100 rows shown. Open the state file for the full export."));
    }
    if (snapshot.error) section.append(rawSection("Export failure", snapshot.error));
    if (Object.hasOwn(snapshot, "state")) section.append(rawSection("Structured state", snapshot.state));
    if (snapshot.path) section.append(button(snapshot.path, "file-row", () => inspectFile(snapshot.path)));
    return section;
  });
}

function renderRecordDetail(detail) {
  state.lastDetail = detail;
  const event = detail.event;
  const kind = eventKind(event);
  const title = element("div", "inspector-title");
  title.append(
    element("span", `pill-badge ${isErrorStatus(event.status) ? "error" : kind}`, kind),
    element("h3", "", actionTitle(event)),
    element("p", "muted", agentLabel(event.agentId)),
  );

  const eventTime = dateValue(event.time ?? event.startedAt);
  if (Number.isFinite(eventTime)) {
    const zoomBtn = button("Zoom Timeline to this record ↗", "button", () =>
      locateRecord(event.id, false).catch(showError),
    );
    zoomBtn.style.marginTop = "10px";
    title.append(zoomBtn);
  }

  const nodes = [title];
  const omittedRecord = !Object.hasOwn(detail, "record");
  const omittedMessage = "Source record body is unavailable in this preview.";

  if (state.inspectorMode === "raw") {
    nodes.push(omittedRecord ? element("p", "gap", omittedMessage) : rawSection("Raw source record", detail.record));
  } else {
    const metadata = inspectorSection("Recorded activity");
    appendMetadata(metadata, [["Time (UTC)", clock(event.time ?? event.startedAt)], ["State", event.status]]);
    nodes.push(metadata);
    const ids = element("details", "technical-details");
    ids.append(element("summary", "", "Technical identifiers"));
    appendMetadata(ids, [
      ["Record", event.id], ["Agent ID", event.agentId], ["Request", event.requestId],
      ["Input", event.inputId], ["Operation", event.operationId], ["Source", event.source?.path],
      ["Line", event.source?.line], ["Byte offset", event.source?.offset],
    ]);

    if (detail.research) {
      const section = inspectorSection("Research evidence");
      appendMetadata(section, [
        ["Candidate", (detail.record?.candidate ?? event.candidate)],
        ["Parent candidate", (detail.record?.basedOn ?? event.basedOn)], ["Official job", (detail.record?.officialJob ?? event.officialJob)],
        ["Score", (detail.record?.score ?? event.score)],
      ]);
      for (const file of detail.research.files) {
        if (file.status !== "verified") section.append(element("p", "gap", `${file.path}: ${file.status}`));
      }
      for (const related of detail.research.related) {
        section.append(button(`${actionTitle(related)} · ${agentLabel(related.agentId)} ↗`, "file-row", () => locateRecord(related.id).catch(showError)));
      }
      if (detail.research.relatedTotal > detail.research.related.length) {
        section.append(element("p", "muted", `Showing ${detail.research.related.length} of ${detail.research.relatedTotal} related records. Search the timeline by patch SHA-256 for all matches.`));
      }
      nodes.push(section);
    }

    if (Object.hasOwn(detail, "serviceStates")) nodes.push(...serviceStateSections(detail.serviceStates));

    if (detail.contextMatches?.length) {
      nodes.push(contextMatchesSection(detail.contextMatches));
    }

    if (detail.truncated && !omittedRecord) nodes.push(element("p", "gap", "Record display is truncated. Open the related raw file and load further ranges."));
    const request = requestEvidence(detail.record);
    if (request) {
      const fields = inspectorSection("Saved request payload");
      appendMetadata(fields, [["Protocol", request.protocol], ["Model", request.model]]);
      fields.append(element("p", "muted", "Saved before transmission. Delivery and upstream observations are recorded separately."));
      nodes.push(fields);
      for (const [name, value] of [["Instructions", request.instructions], ["Reasoning in payload", request.reasoning], ["Native tool schemas in payload", request.tools], ["Token limits in payload", request.tokenLimits], ["Saved input", request.input], ["Before → after changes", request.changes]]) {
        nodes.push(rawSection(name, value === undefined ? "Not recorded" : value));
      }
      nodes.push(rawSection("Before payload", detail.record.before ?? "Not recorded"), rawSection("After payload", detail.record.after ?? "Not recorded"));
    }
    if (detail.record?.diagnostic || detail.record?.error?.diagnostic || detail.record?.event?.error?.diagnostic) nodes.push(rawSection("Recorded framework diagnosis", detail.record.diagnostic ?? detail.record.error?.diagnostic ?? detail.record.event.error.diagnostic));
    if (Object.hasOwn(detail.record ?? {}, "observedTerminalStatus")) nodes.push(rawSection("Upstream terminal observation", detail.record.observedTerminalStatus));
    if (detail.record?.protocolCheck || detail.record?.delivery) nodes.push(rawSection("Protocol check and delivery", { protocolCheck: detail.record.protocolCheck, delivery: detail.record.delivery }));
    const structuredMsgs = request?.messages;
    if (structuredMsgs) {
      const sec = inspectorSection(`Model context (${structuredMsgs.length} items)`);
      const stack = element("div", "msg-stack");
      for (const m of structuredMsgs) {
        const card = element("div", `msg-card${m.highlight ? " highlight" : ""}`);
        card.append(
          element("div", "msg-role", m.role),
          element("div", "msg-text", m.text),
        );
        stack.append(card);
      }
      sec.append(stack);
      nodes.push(sec);
    } else if (typeof detail.record?.detail === "string" && kind === "research") {
      const note = inspectorSection(event.operation === "peer.review" ? "Review" : "Recorded note");
      note.append(element("p", "review-text", detail.record.detail));
      nodes.splice(2, 0, note);
    } else if (kind === "model" && detail.record?.usage) {
      const usage = inspectorSection("Token usage");
      appendMetadata(usage, [["Input", detail.record.usage.inputTokens], ["Output", detail.record.usage.outputTokens]]);
      nodes.push(usage);
    }
    if (!omittedRecord) ids.append(rawSection("Source record", detail.record));
    const relatedFiles = (detail.files ?? []).filter(file => !detail.serviceStates?.some(snapshot => snapshot.path === file.path));
    if (relatedFiles.length) {
      const files = inspectorSection("Related evidence");
      for (const file of relatedFiles) {
        const published = state.run.files?.find(item => item.path === file.path);
        files.append(button(fileTitle(published ?? file), "file-row", () => inspectFile(file.path, 0, false, file.identity)));
      }
      nodes.splice(2, 0, files);
    }
    nodes.push(ids);
  }

  $("#inspector-content").replaceChildren(...nodes);
}

async function inspectRecord(id, identity) {
  const generation = ++state.inspectorGeneration;
  state.selected = id;
  openInspector();
  renderSwimlane();
  renderTrajectory();
  renderEvents();
  $("#inspector-content").replaceChildren(
    element("div", "inspect-loading", "Loading source record…"),
  );
  try {
    const detail = await api(runPath(`/records/${encodeURIComponent(id)}${identity ? `?${new URLSearchParams({ identity })}` : ""}`));
    if (generation !== state.inspectorGeneration) return;
    renderRecordDetail(detail);
    state.inspection = { kind: "record", key: id, identity: detail.event.sourceIdentity };
    saveNavigation();
  } catch (error) {
    if (generation === state.inspectorGeneration) {
      $("#inspector-content").replaceChildren(
        element("div", "inspect-loading", error.message),
      );
    }
  }
}

function inspectAgent(agent) {
  state.inspection = { kind: "agent", key: agent.id };
  saveNavigation();
  ++state.inspectorGeneration;
  state.lastDetail = null;
  openInspector();
  const title = element("div", "inspector-title");
  title.append(
    element("span", "pill-badge input", "Agent"),
    element("h3", "", agentName(agent)),
  );
  const identity = inspectorSection("Agent role");
  appendMetadata(identity, [
    ["Reports to", agent.parentId ? agentLabel(agent.parentId) : undefined],
    ["Profile", agent.profile],
    ["Execution", agent.execution],
    ["Outcome", agent.outcome],
    ["Cleanup", agent.cleanup],
  ]);
  const technical = element("details", "technical-details");
  technical.append(element("summary", "", "Technical details"));
  appendMetadata(technical, [["Agent ID", agent.id], ["Parent ID", agent.parentId]]);
  technical.append(
    rawSection("Profile configuration", agent.profileDefinition ?? "Not recorded"),
    rawSection("Runtime executor and build identity", { executor: state.run.configuration?.executor ?? state.run.configuration?.backend ?? "Not recorded", coreVersion: state.run.format?.coreVersion ?? "Not recorded", worker: state.run.localWorker ?? state.run.configuration?.worker ?? "Not recorded" }),
    ...((agent.configurationRecords ?? []).map(observation => {
      const section = rawSection(observation.type === "session-configuration"
        ? observation.startupEvidence ? observation.status === "observed" ? "Startup observed configuration" : "Startup configuration evidence" : "Configuration observation"
        : observation.type === "startup-prompt-parameter" ? "Startup prompt parameter" : "Configuration record", observation);
      section.append(button("Open original evidence ↗", "file-row", () => inspectRecord(observation.recordId)));
      return section;
    })),
    element("p", "muted", `Showing ${(agent.configurationRecords ?? []).length} of ${agent.configurationRecordTotal ?? 0} configuration records, including pinned startup evidence when recorded and up to 100 recent other records. Request payloads retain their own evidence.`),
    rawSection("Agent summary", agent),
  );
  $("#inspector-content").replaceChildren(title, identity, technical);
}

async function inspectRelation(relation) {
  state.inspection = { kind: "relation", key: relation.id };
  saveNavigation();
  const generation = ++state.inspectorGeneration;
  state.lastDetail = null;
  openInspector();
  if (relation.explicit) {
    $("#inspector-content").replaceChildren(element("div", "inspect-loading", "Checking recorded handoff evidence…"));
    try {
      const detail = await api(runPath(`/records/${encodeURIComponent(relation.id)}`));
      if (generation !== state.inspectorGeneration) return;
      relation = detail.relation;
    } catch (error) {
      if (generation === state.inspectorGeneration) {
        $("#inspector-content").replaceChildren(element("div", "empty-state", error.message));
      }
      return;
    }
  }
  const title = element("div", "inspector-title");
  title.append(
    element("span", "pill-badge service", relation.kind),
    element("h3", "", `${relation.explicit ? relationParticipant(relation, "from") : agentLabel(relation.fromAgentId)} → ${relation.explicit ? relationParticipant(relation, "to") : agentLabel(relation.toAgentId)}`),
  );
  const metadata = inspectorSection("Information handoff");
  appendMetadata(metadata, [
    ["From", relationParticipant(relation, "from")],
    ["To", relationParticipant(relation, "to")],
    ["Time", relation.time],
    ["Object / version", relation.object],
    ["Declared fact", relation.explicit ? relation.kind : undefined],
    ["Recorded check", relation.check],
    ["Evidence gaps", relation.gaps],
  ]);
  const ctxHolder = element("div");
  const links = inspectorSection("Source evidence");
  for (const [index, id] of (relation.evidenceIds ?? []).entries()) {
    const label = relation.evidenceLabels?.[index] ?? `Open record ${index + 1}`;
    links.append(button(`${label} ↗`, "file-row", () => inspectRecord(id)));
  }
  if (relation.fileEvidence) {
    for (const file of relation.fileEvidence) {
      if (file.status === "verified") {
        links.append(button(file.path, "file-row", () => inspectFile(file.path, 0, false, file.identity)));
      }
    }
  } else {
    for (const path of relation.files ?? []) links.append(button(path, "file-row", () => inspectFile(path)));
  }
  $("#inspector-content").replaceChildren(
    title,
    metadata,
    ctxHolder,
    links,
    rawSection("Relation record", relation),
  );
  if (relation.id && !relation.explicit) {
    try {
      const detail = await api(runPath(`/records/${encodeURIComponent(relation.id)}`));
      if (generation === state.inspectorGeneration && detail.contextMatches?.length) {
        ctxHolder.replaceChildren(contextMatchesSection(detail.contextMatches));
      }
    } catch {
      /* Relation links remain available even if context lookup fails. */
    }
  }
}

function reportInline(node, value) {
  for (const part of value.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
    if (part.startsWith("`") && part.endsWith("`")) node.append(element("code", "", part.slice(1, -1)));
    else if (part.startsWith("**") && part.endsWith("**")) node.append(element("strong", "", part.slice(2, -2)));
    else node.append(document.createTextNode(part));
  }
}

function formatHandoffReport(text) {
  const article = element("article", "handoff-report");
  const lines = text.split(/\r?\n/);
  let index = 0;
  const inline = (tag, value) => {
    const node = element(tag);
    reportInline(node, value);
    return node;
  };
  while (index < lines.length) {
    const line = lines[index++].trim();
    if (!line) continue;
    const heading = /^(#{1,6}) (.+)$/.exec(line);
    if (heading) {
      article.append(inline(heading[1].length < 3 ? "h4" : "h5", heading[2]));
    } else if (line.startsWith("```")) {
      const body = [];
      while (index < lines.length && !lines[index].startsWith("```")) body.push(lines[index++]);
      index++;
      article.append(element("pre", "", body.join("\n")));
    } else if (line.startsWith("|")) {
      const table = element("table");
      const body = element("tbody");
      const head = element("thead");
      let rowText = line;
      let first = true;
      while (rowText?.startsWith("|")) {
        if (!/^\|[\s|:-]+$/.test(rowText)) {
          const row = element("tr");
          for (const cell of rowText.split("|").slice(1, -1)) row.append(inline(first ? "th" : "td", cell.trim()));
          (first ? head : body).append(row);
          first = false;
        }
        rowText = lines[index]?.trim();
        if (rowText?.startsWith("|")) index++;
      }
      table.append(head, body);
      const wrapper = element("div", "report-table");
      wrapper.append(table);
      article.append(wrapper);
    } else if (/^[-*] /.test(line)) {
      const list = element("ul");
      list.append(inline("li", line.slice(2)));
      while (/^[-*] /.test(lines[index]?.trim() ?? "")) list.append(inline("li", lines[index++].trim().slice(2)));
      article.append(list);
    } else {
      article.append(inline("p", line));
    }
  }
  return article;
}

async function inspectFile(path, offset = 0, append = false, identity) {
  identity ??= append && state.inspection?.kind === "file" ? state.inspection.identity : undefined;
  const generation = ++state.inspectorGeneration;
  state.lastDetail = null;
  openInspector();
  if (!append) {
    $("#inspector-content").replaceChildren(
      element("div", "inspect-loading", "Loading recorded file…"),
    );
  }
  try {
    const file = await api(
      runPath(
        `/files?${new URLSearchParams({ path, offset: String(offset), limit: "65536", ...(identity ? { identity } : {}) })}`,
      ),
    );
    if (generation !== state.inspectorGeneration) return;
    state.inspection = { kind: "file", key: path, identity: file.identity };
    saveNavigation();
    if (!append) {
      const title = element("div", "inspector-title");
      title.append(
        element("span", "pill-badge service", "recorded file"),
        element("h3", "", fileTitle(state.run.files?.find(item => item.path === path) ?? { path })),
        element("p", "muted", file.identityVerified ? "SHA-256 verified" : "Archived text"),
      );
      const handoff = path === "report.md" && !file.truncated && !file.previewLimited;
      const section = handoff ? formatHandoffReport(file.text) : rawSection("File content", file.text);
      section.id = "file-content";
      const provenance = element("details", "technical-details");
      provenance.append(element("summary", "", "File provenance"));
      appendMetadata(provenance, [["Path", path], ["Identity", file.identity]]);
      if (handoff) provenance.append(rawSection("Original Markdown", file.text));
      $("#inspector-content").replaceChildren(title, section, provenance);
    } else {
      $("#file-content pre").append(document.createTextNode(file.text));
      $("#load-file-more")?.remove();
    }
    if (file.truncated) {
      const more = button("Load next 64 KB", "file-row", () =>
        inspectFile(path, file.nextOffset, true),
      );
      more.id = "load-file-more";
      $("#inspector-content").append(more);
    } else if (file.previewLimited) {
      $("#inspector-content").append(
        element("p", "gap", "End of the static preview. Open the original Run in the installed Trace Viewer for the full file."),
      );
    }
  } catch (error) {
    if (generation === state.inspectorGeneration) {
      $("#inspector-content").replaceChildren(
        element("div", "inspect-loading", error.message),
      );
    }
  }
}

// ============================================================================
// LIVE SSE UPDATES
// ============================================================================
function connectLive(cursor) {
  state.stream?.close();
  state.stream = null;
  if (!pageActive || state.run?.kind === "harness") return;
  const generation = state.generation;
  const stream = new EventSource(
    runPath(`/live?cursor=${encodeURIComponent(cursor)}`),
  );
  state.stream = stream;
  stream.onopen = () => {
    $("#live-state").textContent = "Connected";
    $("#live-state").classList.add("connected");
  };
  stream.onerror = () => {
    $("#live-state").textContent = "Reconnecting";
    $("#live-state").classList.remove("connected");
  };
  let updates = Promise.resolve();
  const refreshSummary = async () => {
    if (generation !== state.generation) return null;
    const run = await api(runPath());
    if (generation !== state.generation) return null;
    state.run = run;
    // Extend a full window before fetching its new tail; preserve a zoomed range.
    rebuildTimelineModel(false);
    if (state.timelinePage) await loadTimelineWindow();
    if (generation !== state.generation) return null;
    renderSummary();
    if (state.follow && state.timelineSearch.trim()) await loadTimelineSearch(state.searchCursor);
    if (state.follow && hasEventFilters()) {
      await loadPage(state.cursor);
    }
    return run;
  };
  const handleUpdateError = (error) => {
    if (generation === state.generation) showError(error);
  };
  stream.addEventListener("refresh", () => {
    updates = updates.then(refreshSummary).catch(handleUpdateError);
  });
  stream.addEventListener("trace", (message) => {
    updates = updates
      .then(async () => {
        if (generation !== state.generation) return;
        const result = JSON.parse(message.data);
        const pageGeneration = state.pageGeneration;
        const run = await refreshSummary();
        if (!run || pageGeneration !== state.pageGeneration) return;
        if (
          state.follow &&
          result.events?.length &&
          !hasEventFilters()
        ) {
          const byId = new Map(state.events.map((event) => [event.id, event]));
          for (const event of result.events) byId.set(event.id, event);
          ++state.pageGeneration;
          state.events = [...byId.values()].slice(-250);
          state.total = result.total ?? run.total ?? state.total;
          state.runTotal = result.runTotal ?? run.total ?? state.total;
          state.nextCursor = result.cursor;
          state.hasMore = result.hasMore;
          renderEvents();
        }
      })
      .catch(handleUpdateError);
  });
}

// ============================================================================
// VIDEO-EDITOR (NLE) WHEEL ZOOM & DRAG PAN ON SWIMLANE + GLOBAL CONTROLS
// ============================================================================
{
  const scroller = $("#swimlane-scroll");
  const padR = 18;

  scroller.addEventListener(
    "wheel",
    (e) => {
      if (state.scale !== "duration" || !state.run) return;
      const rect = scroller.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const railW = timelineRail(rect.width);
      if (localX < railW) return;
      e.preventDefault();
      const trackW = Math.max(1, rect.width - railW - padR - 16);
      const frac = Math.max(0, Math.min(1, (localX - (railW + 8)) / trackW));
      const winSpan = state.winEnd - state.winStart;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.15) {
        panByFraction(e.deltaX / Math.max(300, trackW));
      } else {
        const anchor = state.winStart + frac * winSpan;
        const factor = Math.exp(Math.max(-90, Math.min(90, e.deltaY)) * 0.0042);
        zoomAround(anchor, factor);
      }
    },
    { passive: false },
  );

  let panning = false;
  let startX = 0;
  let panInitS = 0;
  let panInitE = 0;
  scroller.addEventListener("pointerdown", (e) => {
    if (state.scale !== "duration" || e.button !== 0 || !state.run) return;
    const dur = totalDurationMs();
    const rect = scroller.getBoundingClientRect();
    if (e.clientX - rect.left < timelineRail(rect.width)) return;
    if (state.winEnd - state.winStart >= dur * 0.995) {
      swimlaneDragged = false;
      return;
    }
    panning = true;
    swimlaneDragged = false;
    startX = e.clientX;
    panInitS = state.winStart;
    panInitE = state.winEnd;
    scroller.setPointerCapture(e.pointerId);
  });
  scroller.addEventListener("pointermove", (e) => {
    if (!panning) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 4) {
      swimlaneDragged = true;
      const surface = $("#sl-canvas") || $("#sl-svg");
      if (surface) surface.style.cursor = "grabbing";
    }
    if (!swimlaneDragged) return;
    const rect = scroller.getBoundingClientRect();
    const trackW = Math.max(1, rect.width - timelineRail(rect.width) - padR - 16);
    const span = panInitE - panInitS;
    const dur = totalDurationMs();
    const ns = Math.max(0, Math.min(dur - span, panInitS - (dx / trackW) * span));
    setWindow(ns, ns + span);
  });
  const stopPan = () => {
    if (!panning) return;
    panning = false;
    const surface = $("#sl-canvas") || $("#sl-svg");
    if (surface) surface.style.cursor = "grab";
    if (swimlaneDragged) {
      renderTrajectory();
      setTimeout(() => {
        swimlaneDragged = false;
      }, 30);
    }
  };
  scroller.addEventListener("pointerup", stopPan);
  scroller.addEventListener("pointercancel", stopPan);
}

function switchView(view, loadEvents = true) {
  if (state.run?.kind === "harness") view = "artifacts";
  state.view = view;
  saveNavigation();
  for (const item of document.querySelectorAll("[data-view]")) {
    item.setAttribute("aria-selected", String(item.dataset.view === view));
  }
  for (const panel of document.querySelectorAll(".view-panel")) {
    panel.hidden = panel.id !== `${view}-panel`;
  }
  if (view === "timeline") renderTimelineArea();
  if (loadEvents && view === "events" && state.run?.replay && !state.events.length && !state.restoring) {
    loadPage(0).catch(showError);
  }
}

$("#toggle-sidebar").addEventListener("click", () => {
  state.sidebarOpen = !state.sidebarOpen;
  $("#run-sidebar").hidden = !state.sidebarOpen;
  mmBuiltKey = "";
  if (state.run && state.view === "timeline") renderTimelineArea();
});

$("#member-view")?.addEventListener("change", event => {
  state.memberView = event.target.value;
  state.agentFilter = "";
  renderSummary();
  scheduleTimelineWindow();
});
$("#member-filter")?.addEventListener("change", event => {
  state.memberFilter = event.target.value;
  state.agentFilter = "";
  renderSummary();
  loadPage(0).catch(showError);
  scheduleTimelineWindow();
  saveNavigation();
});
$("#run-search").addEventListener("input", renderRuns);
$("#refresh").addEventListener("click", loadRuns);
$("#timeline-search").addEventListener("input", (e) => {
  state.timelineSearch = e.target.value;
  ++state.searchGeneration;
  state.searchPage = null;
  state.searchHistory = [];
  state.searchCursor = 0;
  renderTimelineSearch();
  clearTimeout(timelineSearchTimer);
  timelineSearchTimer = setTimeout(() => loadTimelineSearch(0).catch(showError), 150);
});
$("#timeline-search-previous").addEventListener("click", () =>
  loadTimelineSearch(state.searchHistory.pop() ?? 0).catch(showError),
);
$("#timeline-search-next").addEventListener("click", () => {
  state.searchHistory.push(state.searchCursor);
  loadTimelineSearch(state.searchPage.cursor).catch(showError);
});
$("#spawn-toggle").addEventListener("change", (e) => {
  state.showSpawn = e.target.checked;
  renderSwimlane();
});
$("#raw-tracks-toggle")?.addEventListener("change", (e) => {
  state.rawTracks = e.target.checked;
  applyTimelineDedupe();
  mmBuiltKey = "";
  renderTimelineArea();
});
$("#traj-more").addEventListener("click", () => {
  state.trajLimit += 80;
  renderTrajectory();
});

for (const btn of document.querySelectorAll("[data-scale]")) {
  btn.addEventListener("click", () => {
    state.scale = btn.dataset.scale;
    for (const item of document.querySelectorAll("[data-scale]")) {
      item.classList.toggle("active", item.dataset.scale === state.scale);
    }
    renderTimelineArea();
    scheduleTimelineWindow();
  });
}

$("#zoom-in").addEventListener("click", () =>
  zoomAround((state.winStart + state.winEnd) / 2, 0.5),
);
$("#zoom-out").addEventListener("click", () =>
  zoomAround((state.winStart + state.winEnd) / 2, 2.0),
);
$("#zoom-fit").addEventListener("click", () =>
  setWindow(0, totalDurationMs(), true),
);

$("#event-search").addEventListener("input", () => {
  ++state.pageGeneration;
  state.history = [];
  state.cursor = 0;
  clearTimeout(eventSearchTimer);
  eventSearchTimer = setTimeout(() => loadPage(0).catch(showError), 150);
});
for (const id of ["#agent-filter", "#type-filter", "#attention-filter"]) {
  $(id).addEventListener("change", () => {
    state.history = [];
    state.cursor = 0;
    loadPage(0).catch(showError);
  });
}
$("#previous").addEventListener("click", () =>
  loadPage(state.history.pop() ?? 0).catch(showError),
);
$("#next").addEventListener("click", () => {
  state.history.push(state.cursor);
  loadPage(state.nextCursor).catch(showError);
});
$("#follow").addEventListener("click", () => {
  state.follow = !state.follow;
  $("#follow").setAttribute("aria-pressed", String(state.follow));
  $("#follow").classList.toggle("active", state.follow);
  $("#follow").textContent = state.follow ? "Follow live" : "Live paused";
});
$("#copy-evidence-link")?.addEventListener("click", async () => {
  saveNavigation();
  try { await navigator.clipboard.writeText(location.href); $("#copy-evidence-link").textContent = "Copied"; }
  catch { $("#copy-evidence-link").textContent = "Copy address from browser"; }
});
$("#close-inspector").addEventListener("click", closeInspector);
$("#ins-mode-struct").addEventListener("click", () => {
  state.inspectorMode = "struct";
  openInspector();
  if (state.lastDetail) renderRecordDetail(state.lastDetail);
});
$("#ins-mode-raw").addEventListener("click", () => {
  state.inspectorMode = "raw";
  openInspector();
  if (state.lastDetail) renderRecordDetail(state.lastDetail);
});

for (const tab of document.querySelectorAll("[data-view]")) {
  tab.addEventListener("click", () => switchView(tab.dataset.view));
}

// Theme sync (matching anyswarm website localStorage key)
let storedTheme;
try {
  storedTheme = localStorage.getItem("anyswarm:theme");
} catch {
  /* Storage may be disabled. */
}
document.documentElement.dataset.theme =
  storedTheme ??
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
$("#theme").addEventListener("click", () => {
  const nextTheme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = nextTheme;
  try {
    localStorage.setItem("anyswarm:theme", nextTheme);
  } catch {
    /* Active theme still applies. */
  }
  if (state.run && state.view === "timeline") renderSwimlane();
});
if (typeof MutationObserver === "function") {
  new MutationObserver(() => {
    if (state.run && state.view === "timeline") renderSwimlane();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}

window.addEventListener("resize", () => {
  mmBuiltKey = "";
  if (state.run && state.view === "timeline") renderTimelineArea();
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeInspector();
    return;
  }
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName))
    return;
  if (!state.run || state.view !== "timeline" || state.scale !== "duration")
    return;
  const k = event.key.toLowerCase();
  if (k === "w" || k === "=" || k === "+") {
    event.preventDefault();
    zoomAround((state.winStart + state.winEnd) / 2, 0.65);
  } else if (k === "s" || k === "-") {
    event.preventDefault();
    zoomAround((state.winStart + state.winEnd) / 2, 1.55);
  } else if (k === "a" || event.key === "ArrowLeft") {
    event.preventDefault();
    panByFraction(-0.2);
  } else if (k === "d" || event.key === "ArrowRight") {
    event.preventDefault();
    panByFraction(0.2);
  } else if (k === "0") {
    event.preventDefault();
    setWindow(0, totalDurationMs(), true);
  }
});

window.addEventListener("popstate", restoreNavigation);
window.addEventListener("hashchange", restoreNavigation);
window.addEventListener("pagehide", () => {
  pageActive = false;
  stopRunListPolling();
  state.stream?.close();
  state.stream = null;
});
window.addEventListener("pageshow", () => {
  pageActive = true;
  loadRuns();
  if (state.run && state.run.kind !== "harness" && !state.stream) connectLive(state.run.cursor ?? 0);
});
document.addEventListener?.("visibilitychange", () => {
  if (document.visibilityState === "hidden") stopRunListPolling();
  else if (pageActive) loadRuns();
});
loadRuns();
