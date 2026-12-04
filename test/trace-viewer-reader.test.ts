import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  link,
  mkdtemp,
  writeFile,
  appendFile,
  mkdir,
  symlink,
  utimes,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTraceReader } from "../src/trace-viewer/reader.mjs";

test('Service details link recorded snapshots with capture metadata and recovery calls', async t => {
  const { exportServiceStates } = await import('../src/core/service-trace.js');
  const { notesManifest } = await import('./fixtures/core-notes-service.js');
  const root = await mkdtemp(join(tmpdir(), 'service-observation-viewer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ runtimeId: 'r', config: { schemaVersion: 1 } }));
  await exportServiceStates(new Map([['board', { manifest: notesManifest('board'), adapter: {
    invoke() { return null; },
    exportState() { return { entries: [{ text: 'committed finding' }] }; },
    exportStateMetadata() { return { capturedAt: '2026-01-01T00:00:00Z', revision: 'business-1',
      presentation: { tables: [{ title: 'Entries', path: '/entries', columns: [{ label: 'Text', path: '/text' }] }] } }; },
  } }]]), root, value => value);
  await writeFile(join(root, 'service-calls-recovery-2.jsonl'), JSON.stringify({ phase: 'settled', service: 'board',
    operation: 'publish', caller: { agentId: 'a', runtimeId: 'r' }, operation_id: 'op', attemptId: 'attempt', output: { id: 'entry-1' } }) + '\n');
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  assert.equal(summary.serviceStates[0].status, 'exported');
  assert.equal(summary.serviceStates[0].metadata.revision, 'business-1');
  const event = (await reader.events(id, { type: 'service' })).events.find(event => event.operation === 'publish');
  assert.ok(event, 'recovery-stage calls are indexed');
  const detail = await reader.detail(id, event.id);
  assert.equal(detail.serviceStates[0].state.entries[0].text, 'committed finding');
  assert.equal(detail.serviceStates[0].metadata.capturedAt, '2026-01-01T00:00:00Z');
  assert.ok(detail.files.some(file => file.path.startsWith('service-state.board.')));
  await rm(join(root, detail.serviceStates[0].path));
  assert.equal((await reader.summary(id)).serviceStates[0].status, 'missing');
});

test("the offline demo links a child result to the Root request and exported note", async () => {
  const root = fileURLToPath(new URL("../../test/fixtures/trace-viewer/runs/", import.meta.url));
  const reader = await createTraceReader({ root });
  const runs = await reader.listRuns();
  assert.deepEqual(runs.map((run) => run.id), ["release-notes"]);
  const [{ id }] = runs;
  const summary = await reader.summary(id);
  assert.equal(summary.status, "closed");
  assert.equal(summary.cleanup, "complete");
  assert.equal(summary.agents.length, 2);
  assert.deepEqual(summary.gaps, []);
  assert.equal(
    summary.files.filter((file) => file.kind === "session" && file.path.endsWith(".jsonl")).length,
    2,
  );

  const executions = summary.spans.filter((span) => span.kind === "execution");
  assert.equal(executions.length, 2);
  const [first, second] = executions;
  assert.ok(first.startedAt < second.endedAt && second.startedAt < first.endedAt);
  assert.ok(summary.spans.some((span) => span.kind === "tool"));
  assert.equal(summary.spans.filter((span) => span.kind === "model").length, 6);
  assert.equal(summary.serviceFlow.totalCalls, 1);
  assert.deepEqual(summary.serviceFlow.inbound.map(call => call.service), ["collaboration.spawn_agent"]);
  assert.equal(summary.serviceFlow.outbound[0].to, summary.relations.find(rel => rel.kind === "spawn").toAgentId);
  assert.ok(summary.relations.some(rel => rel.kind === "result"), "non-call result handoff remains inspectable");

  assert.ok(summary.relations.some((relation) => relation.kind === "spawn"));
  const result = summary.relations.find((relation) => relation.kind === "result");
  assert.ok(result);
  assert.equal(result.evidenceIds.length, 3);
  const handoff = await reader.detail(id, result.id);
  assert.ok(handoff.contextMatches.length > 0);
  const request = await reader.detail(id, handoff.contextMatches[0].recordId);
  assert.equal(request.record.agentId, result.toAgentId);
  assert.equal(request.record.seq, 5);
  const response = request.files.find((file) => file.path.endsWith("/response.txt"));
  assert.ok(response);
  assert.match((await reader.file(id, response.path)).text, /event: response\.completed/);

  const note = summary.files.find((file) => file.path.endsWith("/release-note.md"));
  assert.ok(note);
  assert.match((await reader.file(id, note.path)).text, /CSV export includes the active filters/);
});

test("historical Core Run preserves Agent identity, evidence and separate status", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "run"));
  await writeFile(
    join(root, "run/runtime.json"),
    JSON.stringify({
      runtimeId: "r",
      status: "closed",
      cleanup: "pending",
      bots: [{ botId: "a", execution: "stopped", cleanup: "pending" }],
      config: { schemaVersion: 1 },
    }),
  );
  await writeFile(
    join(root, "run/evidence.jsonl"),
    JSON.stringify({
      type: "input",
      botId: "a",
      state: "accepted",
      seq: 1,
      at: "2026-01-01T00:00:00Z",
      runtimeId: "r",
    }) + "\n",
  );
  const reader = await createTraceReader({ root });
  assert.equal((await reader.listRuns()).length, 1);
  const summary = await reader.summary("run");
  assert.equal(summary.cleanup, "pending");
  assert.equal(summary.agents[0].id, "a");
  assert.equal(summary.agents[0].execution, "stopped");
  assert.equal(summary.agents[0].inputs, "accepted");
  const page = await reader.events("run");
  assert.equal(page.events[0].status, "accepted");
  const detail = await reader.detail("run", page.events[0].id);
  assert.equal(detail.record.botId, "a");
  assert.equal(detail.event.source.path, "evidence.jsonl");
});

test("a bundled Harness Run uses its matching project result without reading outside the trace root", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-project-trace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runId = "b73bb38c-cd66-4e5a-a0b6-3cbc5f2db565";
  const runtimeId = "b3e5dff6-000c-4ed1-847b-72a26461309e";
  const run = join(root, runId, runtimeId);
  const id = `${runId}/${runtimeId}`;
  await mkdir(run, { recursive: true });
  await writeFile(join(run, "runtime.json"), JSON.stringify({
    runtimeId, status: "closed", cleanup: "complete",
  }));
  const result = {
    runId, harness: { id: "subagents", apiVersion: 1 }, outcome: "completed",
    result: { runtimeId, reportPath: null, business: { output: "# Hello from anyswarm" }, businessFailure: null },
    cleanup: { status: "complete" },
  };
  const projectReport = join(root, runId, "project-run.json");
  const reader = await createTraceReader({ root });
  assert.equal((await reader.summary(id)).outcome.status, "unknown");

  await writeFile(projectReport, JSON.stringify(result));
  const summary = await reader.summary(id);
  assert.equal(summary.harness, "subagents");
  assert.equal(summary.outcome.status, "completed");
  assert.equal(summary.outcome.output, "# Hello from anyswarm");
  assert.equal(summary.cleanup, "complete");
  await assert.rejects(reader.file(id, "../project-run.json"), { status: 403 });
  const narrowed = await createTraceReader({ root: run });
  assert.equal((await narrowed.summary(runtimeId)).outcome.status, "unknown");

  await writeFile(projectReport, JSON.stringify({ ...result, result: { ...result.result, runtimeId: "another-runtime" } }));
  assert.equal((await reader.summary(id)).outcome.status, "unknown");
  await rm(projectReport);
  await writeFile(join(root, "unrelated.json"), JSON.stringify(result));
  await symlink(join(root, "unrelated.json"), projectReport);
  assert.equal((await reader.summary(id)).outcome.status, "unknown");
});

test("append, partial lines and cursor survive a fresh reader without skipping records", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({ runtimeId: "r", config: { schemaVersion: 1 } }),
  );
  const first =
    JSON.stringify({ type: "input", agentId: "a", state: "accepted", seq: 1 }) +
    "\n";
  await writeFile(join(root, "evidence.jsonl"), first);
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const page = await reader.events(id);
  const second = JSON.stringify({
    type: "native",
    agentId: "a",
    eventType: "agent_start",
    seq: 3,
  });
  await appendFile(join(root, "evidence.jsonl"), second.slice(0, 15));
  assert.equal(
    (await reader.events(id, { cursor: page.cursor })).events.length,
    0,
  );
  await appendFile(join(root, "evidence.jsonl"), second.slice(15) + "\n");
  const restarted = await createTraceReader({ root });
  const next = await restarted.events(id, { cursor: page.cursor });
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].type, "native");
  assert.equal(
    (await restarted.events(id, { cursor: next.cursor })).events.length,
    0,
  );
  assert.ok(
    (await restarted.summary(id)).gaps.some(
      (gap) => gap.kind === "sequence-gap",
    ),
  );
});

test("file reads reject traversal and symlinks without changing source files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({ runtimeId: "r" }),
  );
  await symlink("/etc/passwd", join(root, "escape"));
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  await assert.rejects(reader.file(id, "../secret"), /escapes/);
  await assert.rejects(reader.file(id, "escape"), /Symbolic/);
});

test("100,000 event Run is paginated to 1,000 and refresh only reads appended JSONL bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({ runtimeId: "large" }),
  );
  const lines = Array.from(
    { length: 100000 },
    (_, i) =>
      JSON.stringify({
        type: "input",
        agentId: "a",
        state: "accepted",
        seq: i + 1,
      }) + "\n",
  ).join("");
  await writeFile(join(root, "evidence.jsonl"), lines);
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  assert.equal((await reader.events(id, { limit: 90000 })).events.length, 1000);
  const before = await reader.summary(id);
  const line =
    JSON.stringify({
      type: "input",
      agentId: "a",
      state: "unknown",
      seq: 100001,
    }) + "\n";
  await appendFile(join(root, "evidence.jsonl"), line);
  const next = await reader.events(id, { cursor: before.cursor });
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].status, "unknown");
  assert.equal(
    (await reader.summary(id)).index.bytesRead - before.index.bytesRead,
    Buffer.byteLength(line),
  );
});

test("the timeline caps completed intervals, open intervals and input points together", async (t) => {
  const root = await fixture(t, {
    runtimeId: "bounded-timeline",
    agents: [{ agentId: "a" }, { agentId: "b" }],
  });
  const at = (index) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  const rows = Array.from({ length: 1050 }, (_, index) => ({
    type: "input",
    agentId: "a",
    state: "accepted",
    at: at(index),
    seq: index + 1,
  }));
  rows.push(
    { type: "native", agentId: "a", eventType: "agent_start", workerAt: at(1050), seq: 1051 },
    { type: "native", agentId: "a", eventType: "agent_settled", outcome: "completed", workerAt: at(1051), seq: 1052 },
    { type: "native", agentId: "b", eventType: "agent_start", workerAt: at(1052), seq: 1053 },
  );
  await jsonLines(root, "evidence.jsonl", rows);
  const reader = await createTraceReader({ root });
  const [run] = await reader.listRuns();
  const summary = await reader.summary(run.id);
  assert.equal(summary.spansTruncated, true);
  assert.equal(summary.points.length, 998);
  assert.deepEqual(summary.spans.map(({ status }) => status), ["completed", "open"]);
  const page = await reader.events(run.id, { limit: 1 });
  assert.equal(page.events[0].time, at(0));
});

test("full Run counts and time-window lookup retain early and late activity beyond 2,000 models", async (t) => {
  const root = await fixture(t, { runtimeId: "long-run", status: "closed", agents: [{ agentId: "a" }] });
  const at = (second) => new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString();
  await jsonLines(root, "evidence.jsonl", [0, 3000].flatMap((second) => [
    { type: "native", agentId: "a", eventType: "tool_execution_start", workerAt: at(second),
      event: { toolCallId: `tool-${second}`, toolName: `work_checkout_${second}` } },
    { type: "native", agentId: "a", eventType: "tool_execution_end", workerAt: at(second + 1),
      event: { toolCallId: `tool-${second}`, toolName: `work_checkout_${second}`, isError: false } },
  ]));
  await jsonLines(root, "service-calls.jsonl", [2, 3002].flatMap((second) => [
    { phase: "started", agentId: "a", service: "open-swarm", operation: "invoke",
      operationId: `service-${second}`, at: at(second), input: { tool: `checkout_${second}`, args: {} } },
    { phase: "settled", agentId: "a", service: "open-swarm", operation: "invoke",
      operationId: `service-${second}`, at: at(second + 1), startedAt: at(second), endedAt: at(second + 1) },
  ]));
  for (let index = 0; index < 2005; index++) {
    // Directory order deliberately disagrees with event time.
    const directory = `model-trace/${String(2005 - index).padStart(5, "0")}`;
    await mkdir(join(root, directory), { recursive: true });
    await writeFile(join(root, directory, "request.json"), JSON.stringify({
      agentId: "a", requestId: `request-${index}`, startedAt: at(10 + index),
      after: { model: "long-test", input: [{ content: "not-indexed-prompt" }] },
    }));
    await writeFile(join(root, directory, "result.json"), JSON.stringify({
      endedAt: at(10 + index + 0.5), state: "completed",
    }));
  }
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  assert.deepEqual(summary.activityCounts, { model: 2005, service: 2, tool: 2, input: 0 });
  assert.equal(summary.spans.length + summary.points.length, 1000);
  assert.equal(summary.spansTruncated, true);
  assert.equal(summary.timelineTotal, 2009);
  assert.ok(summary.spans.some((span) => span.label === "work_checkout_3000"));
  assert.ok(summary.spans.some((span) => span.kind === "service" && span.startedAt === at(3002)));
  assert.ok(!summary.spans.some((span) => span.label === "work_checkout_0"));

  const hits = await reader.events(id, { query: "WORK_CHECKOUT_0", type: "tool" });
  assert.equal(hits.total, 2);
  const focused = await reader.timeline(id, { focus: hits.events[1].id });
  assert.ok(focused.spans.some((span) => span.label === "work_checkout_0"));
  assert.equal(focused.focus.recordId, hits.events[1].id);
  assert.equal(focused.focus.time, Date.parse(at(1)));
  assert.equal((await reader.detail(id, focused.focus.recordId)).record.event.toolCallId, "tool-0");
  const wideFocus = await reader.timeline(id, {
    from: Date.parse(at(0)), to: Date.parse(at(4000)), focus: hits.events[0].id,
  });
  assert.equal(wideFocus.spans.length + wideFocus.points.length, 1000);
  assert.ok(wideFocus.spans.some((span) => span.label === "work_checkout_0"));
  assert.equal((await reader.events(id, { query: "checkout_2", type: "service" })).total, 2);
  assert.equal((await reader.events(id, { query: "request-2004", type: "model" })).total, 2);
  assert.equal((await reader.events(id, { query: "long-test", type: "model" })).total, 4010);
  assert.equal((await reader.events(id, { query: "not-indexed-prompt" })).total, 0);
  await assert.rejects(reader.timeline(id, { from: 2, to: 1 }), /from must not exceed/);
  await assert.rejects(reader.timeline(id, { focus: "missing" }), { status: 404 });
});

test("density preserves unrelated and failed activity and includes linked wrappers on raw tracks", async t => {
  const root = await fixture(t, { runtimeId: "density", agents: [{ agentId: "a" }] });
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const tools = [
    { id: "wrapper", name: "as__board__read", isError: false },
    { id: "unrelated", name: "bash", isError: false },
    { id: "failed", name: "write", isError: true },
  ];
  await jsonLines(root, "evidence.jsonl", [
    ...tools.flatMap(({ id, name, isError }) => [
      { type: "native", agentId: "a", eventType: "tool_execution_start", workerAt: at(0),
        event: { toolCallId: id, toolName: name } },
      { type: "native", agentId: "a", eventType: "tool_execution_end", workerAt: at(3),
        event: { toolCallId: id, toolName: name, isError } },
    ]),
    ...Array.from({ length: 1002 }, (_, index) => ({
      type: "input", agentId: "a", state: "accepted", at: at(index + 4),
    })),
  ]);
  await jsonLines(root, "service-calls.jsonl", ["wrapper", "failed"].flatMap(parentOperationId => {
    const entry = { agentId: "a", service: "my.board", operation: "read",
      operationId: parentOperationId + "-service", parentOperationId };
    return [
      { ...entry, phase: "started", at: at(1) },
      { ...entry, phase: "settled", at: at(2), startedAt: at(1), endedAt: at(2) },
    ];
  }));
  await jsonLines(root, "research-events.jsonl", [
    { type: "research", agentId: "a", operation: "team.ready", at: at(2), seq: 1 },
  ]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  const profile = summary.timelineProfile;
  const count = (buckets: number[][]) => buckets.reduce((sum, cell) => sum + cell[1], 0);
  assert.equal(summary.spansTruncated, true);
  assert.equal(profile.from, Date.parse(at(0)));
  assert.equal(profile.foldedCount, 1);
  assert.equal(count(profile.series.a.tool), 2);
  assert.equal(count(profile.rawToolSeries.a), 3);
  assert.equal(count(profile.series.a.service), 2);
  assert.ok(profile.landmarks.some((item) => item.label === "write" && item.status === "failed"));
  assert.equal(summary.serviceFlow.outbound[0].to, "endpoint:my.board");
  const early = await reader.timeline(id, { from: Date.parse(at(0)), to: Date.parse(at(3)) });
  assert.deepEqual(early.spans.filter(span => span.foldedByService).map(span => span.label), ["as__board__read"]);
  assert.equal(early.spans.length, 5);
  assert.equal(early.points.length, 1);
});

test("metadata query filters before pagination, counts matches, and finds appended nested tool names", async (t) => {
  const root = await fixture(t, { runtimeId: "query-pages", agents: [{ agentId: "a", profile: "math-worker" }, { agentId: "b" }] });
  const call = (index, agentId = "a") => {
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    return [
      { agentId, service: "open-swarm", operation: "invoke", operationId: `operation-${index}`,
        requestId: `request-${index}`, at, phase: "started", input: { tool: "work_checkout", args: { private: "not-searchable" } } },
      { agentId, service: "open-swarm", operation: "invoke", operationId: `operation-${index}`,
        requestId: `request-${index}`, at, startedAt: at, endedAt: at, phase: "settled" },
    ];
  };
  await jsonLines(root, "service-calls.jsonl", [
    ...Array.from({ length: 300 }, (_, index) => call(index)).flat(),
    ...call(400, "b"),
  ]);
  await jsonLines(root, "evidence.jsonl", [
    { type: "input", agentId: "a", requestId: "work_checkout", at: "2026-01-01T00:10:00Z" },
  ]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const options = { query: "work_checkout", agentId: "a", type: "service", limit: 250 };
  const first = await reader.events(id, options);
  const second = await reader.events(id, { ...options, cursor: first.cursor });
  const third = await reader.events(id, { ...options, cursor: second.cursor });
  assert.deepEqual([first, second, third].map((page) => [page.events.length, page.total, page.hasMore]),
    [[250, 600, true], [250, 600, true], [100, 600, false]]);
  assert.equal(new Set([...first.events, ...second.events, ...third.events].map((event) => event.id)).size, 600);
  assert.equal(first.runTotal, 603);
  assert.equal((await reader.events(id, { query: "open-swarm.invoke", agentId: "b" })).total, 2);
  assert.equal((await reader.events(id, { query: "operation-299", agentId: "a" })).total, 2);
  assert.equal((await reader.events(id, { query: "request-299", agentId: "a" })).total, 2);
  assert.equal((await reader.events(id, { query: "math-worker" })).total, 601);
  assert.equal((await reader.events(id, { query: "not-searchable" })).total, 0);
  await assert.rejects(reader.events(id, { query: "x".repeat(257) }), /at most 256/);
  await appendFile(join(root, "service-calls.jsonl"), call(500).map(JSON.stringify).join("\n") + "\n");
  const appended = await reader.events(id, { ...options, cursor: third.cursor });
  assert.equal(appended.total, 602);
  assert.equal(appended.events.length, 2);
  assert.equal(appended.hasMore, false);
  assert.equal((await reader.summary(id)).activityCounts.service, 302);
  const [started, settled] = call(501);
  await appendFile(join(root, "service-calls.jsonl"), JSON.stringify(started) + "\n");
  assert.equal((await reader.summary(id)).activityCounts.service, 303);
  await appendFile(join(root, "service-calls.jsonl"), JSON.stringify(settled) + "\n");
  assert.equal((await reader.summary(id)).activityCounts.service, 303);
});

test("native boundaries, unknown service calls and exact Subagents identities have evidence", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({
      runtimeId: "relations",
      agents: [{ agentId: "a" }, { agentId: "b" }],
    }),
  );
  const rows = [
    {
      type: "native",
      agentId: "a",
      eventType: "agent_start",
      workerAt: "2026-01-01T00:00:00Z",
      seq: 1,
    },
    {
      type: "native",
      agentId: "a",
      eventType: "agent_settled",
      workerAt: "2026-01-01T00:00:01Z",
      seq: 2,
    },
    {
      type: "input",
      agentId: "b",
      state: "accepted",
      requestId: "child-initial",
      inputId: "child-input",
      source: "/root",
      seq: 3,
    },
  ];
  await writeFile(
    join(root, "evidence.jsonl"),
    rows.map((x) => JSON.stringify(x) + "\n").join(""),
  );
  const calls = [
    {
      caller: { agentId: "a" },
      service: "collaboration",
      operation: "spawn_agent",
      operation_id: "1",
      phase: "started",
      seq: 1,
    },
    {
      caller: { agentId: "a" },
      service: "collaboration",
      operation: "spawn_agent",
      operation_id: "1",
      phase: "settled",
      seq: 2,
      output: {
        agentId: "b",
        task_name: "/root/child",
        inputId: "child-input",
      },
    },
    {
      caller: { agentId: "b" },
      service: "custom",
      operation: "new_operation",
      phase: "settled",
      seq: 3,
    },
  ];
  await writeFile(
    join(root, "service-calls.jsonl"),
    calls.map((x) => JSON.stringify(x) + "\n").join(""),
  );
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const summary = await reader.summary(id);
  assert.equal(summary.spans.find((span) => span.kind === "execution").startedAt, "2026-01-01T00:00:00Z");
  assert.ok(summary.spans.some((span) => span.kind === "service" && span.startedAt === undefined));
  assert.equal(summary.relations[0].fromAgentId, "a");
  assert.equal(summary.relations[0].toAgentId, "b");
  assert.equal(summary.relations[0].evidenceIds.length, 3);
  assert.ok(
    (await reader.events(id)).events.some(
      (event) => event.label === "new_operation",
    ),
  );
});

test("model results create a new cursor record after requests have been consumed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({ runtimeId: "r" }),
  );
  await mkdir(join(root, "model-trace/request"), { recursive: true });
  await writeFile(
    join(root, "model-trace/request/request.json"),
    JSON.stringify({
      agentId: "a",
      requestId: "q",
      startedAt: "2026-01-01T00:00:00Z",
      before: { input: [] },
    }),
  );
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const first = await reader.events(id);
  assert.equal((await reader.summary(id)).activityCounts.model, 1);
  await writeFile(
    join(root, "model-trace/request/result.json"),
    JSON.stringify({ endedAt: "2026-01-01T00:00:01Z", state: "completed" }),
  );
  const next = await reader.events(id, { cursor: first.cursor });
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].status, "completed");
  assert.equal((await reader.summary(id)).activityCounts.model, 1);
});

for (const [sizeCase, sizeDelta] of [["same-size", 0], ["shorter", -1], ["longer", 1]] as const) {
test(`foreign Runtime model results preserve the cursor for a ${sizeCase} corrected result`, async (t) => {
  const root = await fixture(t, { runtimeId: "local" });
  await mkdir(join(root, "model-trace/q"), { recursive: true });
  await writeFile(join(root, "model-trace/q/request.json"), JSON.stringify({
    runtimeId: "local", agentId: "a", requestId: "q", startedAt: "2026-01-01T00:00:00Z",
  }));
  const resultPath = join(root, "model-trace/q/result.json");
  const result = { endedAt: "2026-01-01T00:00:01Z", state: "completed" };
  await writeFile(resultPath, JSON.stringify({ ...result, runtimeId: "other" }) + "  ");
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  assert.ok(summary.gaps.some(gap => gap.kind === "runtime-mismatch" && gap.path.endsWith("/result.json")));
  assert.equal(summary.activityCounts.model, 1);
  assert.equal(summary.spans.length, 1);
  assert.equal(summary.spans[0].status, "open");
  assert.equal(summary.spans[0].endedAt, undefined);
  const rejected = await reader.events(id, { type: "model" });
  assert.equal(rejected.total, 1);

  // Rejection must not consume any bytes of the future valid result, regardless of file size.
  await writeFile(resultPath, JSON.stringify({ ...result, runtimeId: "local" }) + " ".repeat(2 + sizeDelta));
  const delivered = await reader.events(id, { type: "model", cursor: rejected.cursor });
  assert.equal(delivered.total, 2);
  assert.equal(delivered.events.length, 1);
  assert.equal(delivered.events[0].label, "Model result");
  assert.equal((await reader.events(id, { type: "model", cursor: delivered.cursor })).events.length, 0);
  const repaired = await reader.summary(id);
  assert.equal(repaired.activityCounts.model, 1);
  assert.equal(repaired.spans.length, 1);
  assert.equal(repaired.spans[0].status, "completed");
  assert.equal(repaired.spans[0].evidenceIds.length, 2);
  assert.equal((await reader.events(id, { type: "model" })).total, 2);
});
}

test("Run files endpoint admits recorded evidence and rejects unrelated private files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({ runtimeId: "r" }),
  );
  await writeFile(join(root, ".env"), "SECRET=private");
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  assert.match((await reader.file(id, "runtime.json")).text, /runtimeId/);
  await assert.rejects(reader.file(id, ".env"), /recorded evidence/);
});

test("message handoff links to the target actual model input by immutable message identity", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({
      runtimeId: "r",
      agents: [{ agentId: "a" }, { agentId: "b" }],
    }),
  );
  await writeFile(
    join(root, "harness-report.json"),
    JSON.stringify({
      runtimeId: "r",
      collaboration: {
        members: [
          { agentId: "a", path: "/root" },
          { agentId: "b", path: "/root/child" },
        ],
      },
      result: { done: true },
    }),
  );
  await jsonLines(root, "evidence.jsonl", [
    {
      type: "input",
      agentId: "a",
      state: "accepted",
      requestId: "message-42",
      source: "/root/child",
      seq: 1,
    },
  ]);
  const calls = [
    {
      caller: { agentId: "b" },
      service: "collaboration",
      operation: "send_message",
      phase: "started",
      operation_id: "q",
      seq: 1,
      input: { target: "/root", message: "verified answer" },
    },
    {
      caller: { agentId: "b" },
      service: "collaboration",
      operation: "send_message",
      phase: "settled",
      operation_id: "q",
      seq: 2,
      output: { messageId: "message-42", status: "queued" },
    },
  ];
  await writeFile(
    join(root, "service-calls.jsonl"),
    calls.map((x) => JSON.stringify(x) + "\n").join(""),
  );
  await mkdir(join(root, "model-trace/request"), { recursive: true });
  await writeFile(
    join(root, "model-trace/request/request.json"),
    JSON.stringify({
      agentId: "a",
      requestId: "rq",
      startedAt: "2026-01-01T00:00:01Z",
      before: { input: [] },
      after: {
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: JSON.stringify({
                  id: "message-42",
                  kind: "message",
                  from: "/root/child",
                  text: "verified answer",
                }),
              },
            ],
          },
        ],
      },
    }),
  );
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const summary = await reader.summary(id);
  assert.ok(summary.files.some((file) => file.path === "harness-report.json"));
  assert.equal(summary.outcome.status, "recorded");
  assert.equal(summary.outcome.report, "harness-report.json");
  const detail = await reader.detail(id, summary.relations[0].id);
  assert.equal(detail.contextMatches.length, 1);
  assert.equal(detail.contextMatches[0].requestId, "rq");
  assert.equal(detail.contextMatches[0].agentId, "a");
});

test("FIFO and hard links cannot make evidence reads block or leave the Run boundary", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({ runtimeId: "r" }),
  );
  await writeFile(join(root, "private"), "outside evidence");
  await link(join(root, "private"), join(root, "linked"));
  execFileSync("mkfifo", [join(root, "fifo")]);
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  await assert.rejects(reader.file(id, "fifo"), /regular file/);
  await assert.rejects(reader.file(id, "linked"), /Hard links/);
});

async function fixture(t, runtime = { runtimeId: "r" }) {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-reader-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "runtime.json"), JSON.stringify(runtime));
  return root;
}

async function jsonLines(root, path, rows) {
  await writeFile(
    join(root, path),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
}

test("native failed and aborted outcomes survive execution settlement", async (t) => {
  const root = await fixture(t);
  await jsonLines(root, "evidence.jsonl", [
    { type: "native", agentId: "a", eventType: "agent_start", seq: 1 },
    {
      type: "native",
      agentId: "a",
      eventType: "agent_settled",
      outcome: "failed",
      seq: 2,
    },
    { type: "native", agentId: "b", eventType: "agent_start", seq: 3 },
    {
      type: "native",
      agentId: "b",
      eventType: "agent_settled",
      outcome: "aborted",
      seq: 4,
    },
  ]);
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const summary = await reader.summary(id);
  assert.equal(
    summary.agents.find((agent) => agent.id === "a").outcome,
    "failed",
  );
  assert.equal(
    summary.agents.find((agent) => agent.id === "b").outcome,
    "aborted",
  );
  assert.deepEqual(
    summary.spans.map((span) => span.status),
    ["failed", "aborted"],
  );
  const page = await reader.events(id);
  assert.equal((await reader.timeline(id, { focus: page.events[0].id })).focus.time, null);
});

test("empty and partially written model requests recover when the final record arrives", async (t) => {
  const root = await fixture(t);
  await mkdir(join(root, "model-trace/q"), { recursive: true });
  const path = join(root, "model-trace/q/request.json");
  await writeFile(path, "");
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  assert.equal((await reader.events(id)).events.length, 0);
  const request = JSON.stringify({
    agentId: "a",
    requestId: "q",
    startedAt: "2026-01-01T00:00:00Z",
    before: { input: [] },
  });
  await writeFile(path, request.slice(0, -5));
  assert.equal((await reader.events(id)).events.length, 0);
  await writeFile(path, request + "\n");
  const events = (await reader.events(id)).events;
  assert.equal(events.length, 1);
  assert.equal(events[0].requestId, "q");
});

test("record detail rejects overwritten, replaced and truncated source files", async (t) => {
  const root = await fixture(t);
  const path = join(root, "evidence.jsonl");
  const rows = [
    { type: "input", agentId: "a", state: "accepted", seq: 1 },
    { type: "input", agentId: "a", state: "accepted", seq: 2 },
  ];
  await jsonLines(root, "evidence.jsonl", rows);
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const event = (await reader.events(id)).events[0];
  // The inode and byte count survive an in-place overwrite.
  await jsonLines(
    root,
    "evidence.jsonl",
    rows.map((row) => ({ ...row, agentId: "b" })),
  );
  await assert.rejects(
    reader.detail(id, event.id),
    /source.*changed|source.*replaced/i,
  );
  // Retaining the first record while truncating the suffix still invalidates its original source identity.
  await jsonLines(root, "evidence.jsonl", [rows[0]]);
  assert.equal((await reader.events(id)).events.length, 0);
  await assert.rejects(
    reader.detail(id, event.id),
    /source.*changed|source.*replaced/i,
  );
  await rm(path);
  await jsonLines(root, "evidence.jsonl", rows);
  await assert.rejects(
    reader.detail(id, event.id),
    /source.*changed|source.*replaced/i,
  );
});

test("custom Services and unregistered identities cannot manufacture Subagents relations", async (t) => {
  const root = await fixture(t, {
    runtimeId: "r",
    agents: [{ agentId: "a" }, { agentId: "b" }],
  });
  await jsonLines(root, "evidence.jsonl", [
    {
      type: "input",
      runtimeId: "another",
      agentId: "ghost",
      state: "accepted",
      requestId: "spoofed",
      seq: 1,
    },
  ]);
  await jsonLines(root, "service-calls.jsonl", [
    {
      caller: { agentId: "a" },
      service: "custom",
      operation: "spawn_agent",
      phase: "settled",
      seq: 1,
      output: { agentId: "b" },
    },
    {
      caller: { agentId: "ghost" },
      service: "collaboration",
      operation: "spawn_agent",
      phase: "settled",
      seq: 2,
      output: { agentId: "b" },
    },
  ]);
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const summary = await reader.summary(id);
  assert.equal(summary.relations.length, 0);
  assert.ok(summary.gaps.some((gap) => gap.kind === "runtime-mismatch"));
  assert.ok(
    !(await reader.events(id)).events.some((event) => event.type === "input"),
  );
  assert.equal((await reader.events(id)).events.length, 2);
});

test("result return requires the child event, accepted target input and exact archived envelope", async (t) => {
  const root = await fixture(t, {
    runtimeId: "r",
    agents: [{ agentId: "parent" }, { agentId: "child" }],
  });
  await writeFile(
    join(root, "harness-report.json"),
    JSON.stringify({
      collaboration: {
        members: [
          { agentId: "parent", path: "/root" },
          { agentId: "child", path: "/root/helper" },
        ],
      },
    }),
  );
  await jsonLines(root, "evidence.jsonl", [
    {
      type: "event",
      agentId: "child",
      seq: 1,
      event: { type: "settled", seq: 8, outcome: "completed" },
    },
    {
      type: "input",
      agentId: "parent",
      seq: 2,
      state: "accepted",
      requestId: "result-1",
      source: "/root/helper",
    },
  ]);
  await mkdir(join(root, "parent/session/files"), { recursive: true });
  await writeFile(
    join(root, "parent/session/manifest.json"),
    JSON.stringify({ files: [{ path: "session.jsonl" }] }),
  );
  const envelope = {
    id: "result-1",
    kind: "result",
    from: "/root/helper",
    eventSeq: 8,
    outcome: "completed",
  };
  await jsonLines(root, "parent/session/files/session.jsonl", [
    {
      type: "message",
      message: {
        role: "user",
        content: [
          { type: "text", text: JSON.stringify({ ...envelope, eventSeq: 99 }) },
        ],
      },
    },
    {
      type: "message",
      message: {
        role: "user",
        content: [{ type: "text", text: JSON.stringify(envelope) }],
      },
    },
  ]);
  await mkdir(join(root, "model-trace/request"), { recursive: true });
  await writeFile(
    join(root, "model-trace/request/request.json"),
    JSON.stringify({
      agentId: "parent",
      requestId: "model-q",
      startedAt: "2026-01-01T00:00:00Z",
      before: {},
      after: {
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: JSON.stringify({ ...envelope, id: "result-1-extra" }),
              },
            ],
          },
          {
            role: "user",
            content: [{ type: "input_text", text: JSON.stringify(envelope) }],
          },
        ],
      },
    }),
  );
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const summary = await reader.summary(id);
  assert.equal(summary.relations.length, 1);
  assert.equal(summary.relations[0].kind, "result");
  assert.equal(summary.relations[0].eventSeq, 8);
  assert.equal(summary.relations[0].evidenceIds.length, 3);
  const detail = await reader.detail(id, summary.relations[0].id);
  assert.equal(detail.contextMatches.length, 1);
  assert.equal(detail.contextMatches[0].requestId, "model-q");
});

test("malformed artifact manifest paths cannot register unrelated files", async (t) => {
  const root = await fixture(t, { runtimeId: "r", agents: [{ agentId: "a" }] });
  await mkdir(join(root, "a/artifacts"), { recursive: true });
  await writeFile(
    join(root, "a/artifacts/manifest.json"),
    JSON.stringify({ files: [{ path: "../../../private.env" }] }),
  );
  await writeFile(join(root, "private.env"), "private");
  const reader = await createTraceReader({ root });
  const id = (await reader.listRuns())[0].id;
  const summary = await reader.summary(id);
  assert.ok(summary.gaps.some((gap) => gap.kind === "invalid-path"));
  await assert.rejects(
    reader.file(id, "a/artifacts/files/../../../private.env"),
    /recorded evidence/,
  );
});

test("historical summary exposes points for inputs and archived Session tool results plus Substrate peer labels", async (t) => {
  const root = await fixture(t, {
    runtimeId: "sub-1",
    agents: [{ agentId: "f3eec208-aaaa-bbbb-cccc-000000000001" }],
    modelTrace: { recorded: 1 },
    evidence: { recorded: 1 },
  });
  await writeFile(
    join(root, "harness-report.json"),
    JSON.stringify({
      runtimeId: "sub-1",
      peers: [{ agentId: "f3eec208-aaaa-bbbb-cccc-000000000001", index: 0 }],
    }),
  );
  await jsonLines(root, "evidence.jsonl", [
    {
      type: "input",
      agentId: "f3eec208-aaaa-bbbb-cccc-000000000001",
      state: "accepted",
      source: "host",
      at: "2026-01-01T00:00:01Z",
      seq: 1,
    },
  ]);
  await mkdir(join(root, "f3eec208-aaaa-bbbb-cccc-000000000001/session/files"), {
    recursive: true,
  });
  await writeFile(
    join(root, "f3eec208-aaaa-bbbb-cccc-000000000001/session/manifest.json"),
    JSON.stringify({ files: [{ path: "session.jsonl" }] }),
  );
  await jsonLines(
    root,
    "f3eec208-aaaa-bbbb-cccc-000000000001/session/files/session.jsonl",
    [
      {
        type: "message",
        timestamp: "2026-01-01T00:00:02Z",
        message: { role: "toolResult", toolName: "bash", isError: false },
      },
      {
        type: "message",
        timestamp: "2026-01-01T00:00:03Z",
        message: { role: "toolResult", toolName: "edit", isError: true },
      },
    ],
  );
  await mkdir(join(root, "model-trace/m1"), { recursive: true });
  await writeFile(
    join(root, "model-trace/m1/request.json"),
    JSON.stringify({
      agentId: "f3eec208-aaaa-bbbb-cccc-000000000001",
      requestId: "m1",
      startedAt: "2026-01-01T00:00:01.500Z",
      after: { model: "gpt-test", input: [] },
    }),
  );
  await writeFile(
    join(root, "model-trace/m1/result.json"),
    JSON.stringify({
      endedAt: "2026-01-01T00:00:02.500Z",
      state: "completed",
      usage: { input_tokens: 120, output_tokens: 45 },
    }),
  );

  const reader = await createTraceReader({ root });
  const [run] = await reader.listRuns();
  assert.equal(run.modelCount, 1);
  assert.equal(run.evidenceCount, 1);

  const summary = await reader.summary(run.id);
  assert.equal(summary.harness, "Substrate");
  assert.equal(summary.hasNative, false);
  assert.equal(summary.agents[0].label, "peer-0 (f3eec2)");

  const inputPoints = summary.points.filter((p) => p.kind === "input");
  const toolPoints = summary.points.filter((p) => p.kind === "tool");
  assert.equal(inputPoints.length, 1);
  assert.equal(inputPoints[0].label, "host");
  assert.equal(toolPoints.length, 2);
  assert.deepEqual(
    toolPoints.map((p) => [p.label, p.status, p.sourceKind]),
    [
      ["bash", "returned", "session"],
      ["edit", "failed", "session"],
    ],
  );

  const modelSpan = summary.spans.find((s) => s.kind === "model");
  assert.equal(modelSpan.model, "gpt-test");
  assert.deepEqual(modelSpan.usage, { inputTokens: 120, outputTokens: 45 });

  // Historical session tool point must resolve back to the archived session record.
  const toolDetail = await reader.detail(run.id, toolPoints[0].id);
  assert.equal(toolDetail.record.message.toolName, "bash");
});

test("historical activity counts include undated Session tool results without inventing timeline positions", async (t) => {
  const root = await fixture(t, { runtimeId: "legacy", agents: [{ agentId: "a" }] });
  const sessionPath = "a/session/files/session.jsonl";
  await mkdir(join(root, "a/session/files"), { recursive: true });
  await writeFile(join(root, "a/session/manifest.json"), JSON.stringify({ files: [{ path: "session.jsonl" }] }));
  await jsonLines(root, sessionPath, [
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "undated_tool" }] } },
    { type: "message", message: { role: "toolResult", toolName: "undated_tool" } },
    { type: "message", timestamp: "invalid", message: { role: "toolResult", toolName: "invalid_time_tool" } },
    { type: "message", timestamp: "2026-01-01T00:00:02Z", message: { role: "toolResult", toolName: "dated_tool" } },
  ]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  assert.equal(summary.activityCounts.tool, 3, "Count each result, not its assistant toolCall projection");
  assert.equal(summary.points.length, 1);
  assert.equal(summary.points[0].label, "dated_tool");
  const hits = await reader.events(id, { query: "undated_tool", type: "tool" });
  const event = hits.events.find(event => event.status === "returned");
  assert.ok(event);
  const focused = await reader.timeline(id, { focus: event.id });
  assert.equal(focused.focus.time, null);
  assert.equal(focused.points.some(point => point.id === event.id), false);
  assert.equal((await reader.detail(id, event.id)).record.message.toolName, "undated_tool");

  await appendFile(join(root, sessionPath), JSON.stringify({ type: "message", message: {
    role: "toolResult", toolName: "appended_tool",
  } }) + "\n");
  assert.equal((await reader.summary(id)).activityCounts.tool, 4);
  assert.equal((await reader.summary(id)).activityCounts.tool, 4, "Refreshing must not count the same archived result twice");
  await jsonLines(root, "evidence.jsonl", [
    { type: "native", agentId: "a", eventType: "tool_execution_start", seq: 1, event: { toolCallId: "t", toolName: "dated_tool" } },
    { type: "native", agentId: "a", eventType: "tool_execution_end", seq: 2, event: { toolCallId: "t", toolName: "dated_tool" } },
  ]);
  assert.equal((await reader.summary(id)).activityCounts.tool, 1, "Native boundaries remain authoritative when available");
});

test("Subagents relations expose descriptive evidenceLabels", async () => {
  const root = fileURLToPath(
    new URL("../../test/fixtures/trace-viewer/runs/", import.meta.url),
  );
  const reader = await createTraceReader({ root });
  const summary = await reader.summary("release-notes");
  assert.equal(summary.harness, "Subagents");
  assert.equal(summary.hasNative, true);
  const spawn = summary.relations.find((r) => r.kind === "spawn");
  const result = summary.relations.find((r) => r.kind === "result");
  assert.deepEqual(spawn.evidenceLabels, [
    "Service start",
    "Service settled",
    "Child initial input",
  ]);
  assert.deepEqual(result.evidenceLabels, [
    "Child settled",
    "Core input admission",
    "Destination Session envelope",
  ]);
});

test('explicit Harness members preserve four identities across twenty-one instances', async t => {
  const root = await fixture(t, { runtimeId: 'members', agents: Array.from({ length: 21 }, (_, i) => ({ agentId: `a${i}` })) });
  const members = Array.from({ length: 4 }, (_, i) => ({ id: `m${i}`, label: 'Repeated name', instances: Array.from({ length: i === 0 ? 6 : 5 }, (_, j) => ({
    runtimeId: 'members', agentId: `a${i === 0 ? j : 6 + (i - 1) * 5 + j}`, createdAt: '2026-01-01T00:00:00Z', reason: j ? 'Harness replacement' : 'Initial spawn',
  })) }));
  await writeFile(join(root, 'harness-report.json'), JSON.stringify({ runtimeId: 'members', collaboration: { schemaVersion: 1, runtimeId: 'members', members } }));
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  assert.equal(summary.members.length, 4);
  assert.equal(summary.agents.length, 21);
  assert.equal(summary.members[0].instances.length, 6);
  assert.equal(summary.agents.find(a => a.id === 'a20').memberId, 'm3');
  await writeFile(join(root, 'harness-report.json'), JSON.stringify({ runtimeId: 'foreign', collaboration: { schemaVersion: 1, runtimeId: 'foreign', members } }));
  assert.equal((await reader.summary(id)).members.length, 0);
});

test("handoff file evidence follows actual archived bytes without changing historical acceptance", async (t) => {
  const root = await fixture(t, { runtimeId: "handoff-file", agents: [{ agentId: "a" }] });
  const path = "a/artifacts/files/report.txt";
  const manifestPath = join(root, "a/artifacts/manifest.json");
  const reportPath = join(root, "handoff-report.json");
  const archivedPath = join(root, path);
  const original = "original bytes";
  const changed = "oriGINAL bytes";
  const stamp = new Date("2026-01-01T00:00:00.000Z");
  await mkdir(join(root, "a/artifacts/files"), { recursive: true });
  async function record(version) {
    const sha256 = createHash("sha256").update(version).digest("hex");
    await writeFile(manifestPath, JSON.stringify({ files: [{ path: "report.txt", bytes: version.length, sha256 }] }));
    await writeFile(reportPath, JSON.stringify({
      runtimeId: "handoff-file", business: { status: "completed" }, artifactVerification: { status: "passed" },
      collaboration: {
        schemaVersion: 1, runtimeId: "handoff-file",
        members: [{ id: "a", instances: [{ runtimeId: "handoff-file", agentId: "a" }] }],
        relations: [{ id: "accept", kind: "business-accepted", fromMemberId: "a", toMemberId: "a",
          object: { id: "deliverable", version: sha256 }, evidenceRefs: [{ path, sha256 }] }],
      },
    }));
  }
  await record(original);
  await writeFile(archivedPath, original);
  await utimes(archivedPath, stamp, stamp);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const initial = await reader.summary(id);
  assert.deepEqual(initial.relations[0].files, [path]);
  const [link] = initial.relations[0].fileEvidence;
  assert.equal(link.status, "verified");
  assert.match(link.identity, /^sha256:[0-9a-f]{64}$/);
  const firstPage = await reader.file(id, path, { identity: link.identity, limit: 3 });
  assert.equal(firstPage.text, "ori");
  assert.equal(firstPage.truncated, true);

  // Same path, inode, size and user-settable mtime. Bytes beyond the first page still matter.
  await writeFile(archivedPath, changed);
  await utimes(archivedPath, stamp, stamp);
  await assert.rejects(reader.file(id, path, { identity: link.identity, limit: 3 }), /version changed/i);
  const { relation: openedAfterChange } = await reader.detail(id, initial.relations[0].id);
  assert.equal(openedAfterChange.fileEvidence[0].status, "version-changed");
  assert.deepEqual(openedAfterChange.files, []);
  const replaced = await reader.summary(id);
  assert.equal(replaced.outcome.status, "completed");
  assert.equal(replaced.verification.status, "passed");
  assert.equal(replaced.relations[0].id, initial.relations[0].id);
  assert.equal(replaced.relations[0].kind, "business-accepted");
  assert.deepEqual(replaced.relations[0].files, []);
  assert.equal(replaced.relations[0].fileEvidence[0].status, "version-changed");
  assert.match(replaced.relations[0].gaps[0], /version changed/i);
  assert.equal(replaced.files.find(item => item.path === path).availability, "version-changed");

  await rm(archivedPath);
  const { relation: openedAfterDelete } = await reader.detail(id, initial.relations[0].id);
  assert.equal(openedAfterDelete.fileEvidence[0].status, "missing");
  const missing = await reader.summary(id);
  assert.deepEqual(missing.relations[0].files, []);
  assert.equal(missing.relations[0].fileEvidence[0].status, "missing");
  assert.match(missing.relations[0].gaps[0], /missing/i);
  await assert.rejects(reader.file(id, path, { identity: link.identity }), { status: 404 });

  await record(changed);
  await writeFile(archivedPath, changed);
  const current = await reader.summary(id);
  assert.equal(current.relations[0].fileEvidence[0].status, "verified");
  await assert.rejects(reader.file(id, path, { identity: link.identity }), /version changed/i);

  await writeFile(manifestPath, JSON.stringify({ files: [] }));
  const { relation: unlisted } = await reader.detail(id, current.relations[0].id);
  assert.equal(unlisted.fileEvidence[0].status, "record-mismatch");
  assert.deepEqual(unlisted.files, []);
  await assert.rejects(reader.file(id, path), { status: 403 });
});

test('shared record identity rejects a replaced same-path record after a fresh reader', async t => {
  const root = await fixture(t, { runtimeId: 'identity' });
  await jsonLines(root, 'evidence.jsonl', [{ type: 'input', agentId: 'a', state: 'accepted', requestId: 'first' }]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const [event] = (await reader.events(id)).events;
  await jsonLines(root, 'evidence.jsonl', [{ type: 'input', agentId: 'a', state: 'accepted', requestId: 'other' }]);
  const fresh = await createTraceReader({ root });
  await assert.rejects(fresh.detail(id, event.id), /not found/i);
});

test('Harness relations require matching participants, operation and object version', async t => {
  const root = await fixture(t, { runtimeId: 'handoff', agents: [{ agentId: 'writer' }, { agentId: 'reader' }] });
  await jsonLines(root, 'service-calls.jsonl', [{ phase: 'settled', service: 'messages', operation: 'get', operation_id: 'read-one', caller: { agentId: 'reader' }, output: { key: 'message-one', version: 'v1' } }]);
  const collaboration = { schemaVersion: 1, runtimeId: 'handoff', members: ['writer', 'reader'].map(id => ({ id, label: id, instances: [{ runtimeId: 'handoff', agentId: id }] })), relations: [
    { id: 'valid', kind: 'read', fromMemberId: 'writer', toMemberId: 'reader', object: { id: 'message-one', version: 'v1' }, evidenceRefs: [{ serviceId: 'messages', operation: 'get', operationId: 'read-one', agentId: 'reader' }] },
    { id: 'wrong-version', kind: 'adopted', fromMemberId: 'writer', toMemberId: 'reader', object: { id: 'message-one', version: 'v2' }, evidenceRefs: [{ serviceId: 'messages', operation: 'get', operationId: 'read-one', agentId: 'reader' }] },
  ] };
  await writeFile(join(root, 'harness-report.json'), JSON.stringify({ runtimeId: 'handoff', collaboration }));
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  const valid = summary.relations.find(relation => relation.object?.version === 'v1');
  assert.equal(valid.evidenceIds.length, 1);
  assert.equal(valid.toAgentId, 'reader');
  assert.equal(valid.fromAgentId, undefined, 'The Reader cannot substitute a current writer for an unreferenced instance');
  const mismatch = summary.relations.find(relation => relation.object?.version === 'v2');
  assert.equal(mismatch.evidenceIds.length, 0);
  assert.equal(mismatch.toAgentId, undefined, 'A mismatched operation does not establish the instance');
  assert.match(mismatch.gaps[0], /version/);
  assert.equal((await reader.events(id, { memberId: 'writer' })).events.length, 0);
  assert.equal((await reader.events(id, { memberId: 'reader' })).events.length, 1);
});

test('shared file source identity rejects a replacement after reopening the Reader', async t => {
  const root = await fixture(t, { runtimeId: 'file-link' });
  await jsonLines(root, 'evidence.jsonl', [{ type: 'input', agentId: 'a' }]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const original = await reader.file(id, 'evidence.jsonl');
  await rm(join(root, 'evidence.jsonl'));
  await jsonLines(root, 'evidence.jsonl', [{ type: 'input', agentId: 'b' }]);
  const fresh = await createTraceReader({ root });
  await assert.rejects(fresh.file(id, 'evidence.jsonl', { identity: original.identity }), /replaced/);
});

test('configuration intent, startup parameter and ready observations retain their own evidence', async t => {
  const root = await fixture(t, { runtimeId: 'configuration', config: { profiles: { initial: { model: 'default', services: { messages: ['get'] } } } } });
  await jsonLines(root, 'evidence.jsonl', [
    { type: 'management', operation: 'profile.register', definition: { id: 'dynamic', digest: 'profile-digest', profile: { model: 'default', session: { thinkingLevel: 'high' } } } },
    { type: 'spawn', state: 'registered', agentId: 'a', profile: 'dynamic', requestId: 'spawn-a', session: { tools: ['read'] } },
    { type: 'startup-prompt-parameter', agentId: 'a', requestId: 'spawn-a', profileDigest: 'profile-digest', systemPromptSha256: 'prompt-hash' },
    { type: 'session-configuration', agentId: 'a', source: 'ready', status: 'observed', workerSequence: 8, workerAt: '2026-01-01T00:00:00Z', configuration: { thinkingLevel: 'high', tools: ['read'] } },
    { type: 'session-event', agentId: 'a', workerSequence: 9, event: { type: 'settings', operationId: 'configure-a', configuration: { thinkingLevel: 'low' } } },
  ]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const { agents } = await reader.summary(id);
  assert.equal(agents[0].profileDefinition.digest, 'profile-digest');
  const records = agents[0].configurationRecords;
  assert.equal(records[0].session.tools[0], 'read');
  assert.equal(records[1].systemPromptSha256, 'prompt-hash');
  assert.equal(records[2].workerSequence, 8);
  assert.equal(records[3].operationId, 'configure-a');
  assert.equal((await reader.detail(id, records[2].recordId)).record.configuration.thinkingLevel, 'high');
});


test("cleanup evidence preserves unknown, partial and explicitly empty resource lists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-cleanup-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reports = [
    { runtimeId: "missing", status: "closed" },
    { runtimeId: "empty", pending: [], agents: [] },
    { runtimeId: "pending-only", pending: [] },
    { runtimeId: "agents-only", agents: [{ agentId: "a" }, { agentId: "b", cleanup: "complete" }] },
    { runtimeId: "legacy", bots: [{ botId: "old", cleanup: "pending" }] },
  ];
  for (const report of reports) {
    await mkdir(join(root, report.runtimeId));
    await writeFile(join(root, report.runtimeId, "runtime.json"), JSON.stringify(report));
  }
  const reader = await createTraceReader({ root });
  assert.equal((await reader.summary("missing")).pendingResources, undefined);
  assert.deepEqual((await reader.summary("empty")).pendingResources, { pending: [], agents: [] });
  assert.deepEqual((await reader.summary("pending-only")).pendingResources, { pending: [] });
  assert.deepEqual((await reader.summary("agents-only")).pendingResources, {
    agents: [{ agentId: "a", cleanup: "unknown" }],
  });
  assert.deepEqual((await reader.summary("legacy")).pendingResources, {
    agents: [{ botId: "old", cleanup: "pending" }],
  });
});


test("standalone business outcomes identify the selected Harness report", async (t) => {
  const root = await fixture(t, { runtimeId: "local-report" });
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  await writeFile(join(root, "handoff-report.json"), JSON.stringify({
    runtimeId: "local-report", business: { status: "completed" },
  }));
  const handoff = await reader.summary(id);
  assert.equal(handoff.harness, "Messages");
  assert.deepEqual(handoff.outcome, { status: "completed", report: "handoff-report.json" });
  await writeFile(join(root, "harness-report.json"), JSON.stringify({
    runtimeId: "local-report", harness: "Project", business: { status: "failed" },
  }));
  const project = await reader.summary(id);
  assert.equal(project.harness, "Project");
  assert.deepEqual(project.outcome, { status: "failed", report: "harness-report.json" });
});

test('local Worker summary keeps only the recorded build identity fields', async t => {
  const localWorker = { reference: 'anyswarm-local:build', id: 'sha256:image', protocol: 'anyswarm-core-v2',
    executor: 'pi', version: '1.3.0', executorDigest: 'sha256:executor',
    sdkVersion: '0.4.0', sdkDigest: 'sha256:sdk', fingerprint: 'build-fingerprint', source: 'cache' };
  const root = await fixture(t, { runtimeId: 'worker-build', localWorker: { ...localWorker,
    executorEntry: '/local/pi-entry.js', privateFile: '/private/worker.json', arbitrary: { secret: 'must-not-project' } } });
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  assert.deepEqual((await reader.summary(id)).localWorker, localWorker);
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ runtimeId: 'worker-build', config: { worker: 'historical-worker' } }));
  const historical = await createTraceReader({ root });
  const summary = await historical.summary(id);
  assert.equal(summary.localWorker, undefined);
  assert.equal(summary.configuration.worker, 'historical-worker');
});

test('startup evidence survives a long configuration history in chronological bounded output', async t => {
  const root = await fixture(t, { runtimeId: 'long-configuration' });
  const changes = Array.from({ length: 150 }, (_, index) => ({ type: 'session-event', agentId: 'a',
    event: { type: 'settings', operationId: `change-${index}`, configuration: { thinkingLevel: 'low' } } }));
  await jsonLines(root, 'evidence.jsonl', [
    { type: 'startup-prompt-parameter', agentId: 'a', systemPromptSha256: 'startup-hash' },
    { type: 'session-configuration', agentId: 'a', source: 'ready', status: 'observed', configuration: { thinkingLevel: 'high' } },
    ...changes,
    { type: 'session-configuration', agentId: 'legacy', source: 'ready' },
    ...changes.map(record => ({ ...record, agentId: 'legacy' })),
  ]);
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const { agents } = await reader.summary(id);
  const records = agents[0].configurationRecords;
  assert.equal(agents[0].configurationRecordTotal, 152);
  assert.equal(records.length, 102);
  assert.equal(records[0].systemPromptSha256, 'startup-hash');
  assert.equal(records[0].startupEvidence, true);
  assert.equal(records[1].configuration.thinkingLevel, 'high');
  assert.equal(records[1].startupEvidence, true);
  assert.equal(records[2].operationId, 'change-50');
  assert.equal(records.at(-1).operationId, 'change-149');
  assert.equal((await reader.detail(id, records[1].recordId)).record.configuration.thinkingLevel, 'high');
  const legacy = agents.find(agent => agent.id === 'legacy').configurationRecords;
  assert.equal(legacy.length, 101);
  assert.equal(legacy[0].type, 'session-configuration');
  assert.equal(legacy[0].startupEvidence, true);
  assert.equal('configuration' in legacy[0] && legacy[0].configuration !== undefined, false);
  assert.equal(legacy[1].operationId, 'change-50');
});

test('AutoResearch candidate inspection connects the journal and verifies the saved patch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'research-viewer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'candidates'));
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ runtimeId: 'r', config: { schemaVersion: 1 } }));
  const patch = 'diff --git a/include/example.h b/include/example.h\n+contact: fixture-author@example.test\n';
  const sha256 = createHash('sha256').update(patch).digest('hex');
  const path = 'candidates/candidate-9.patch';
  await writeFile(join(root, path), patch);
  const at = '2026-01-01T00:00:00Z';
  const common = { type: 'research', runtimeId: 'r', at, candidate: 'candidate-9', sha256 };
  await writeFile(join(root, 'research-events.jsonl'), [
    { ...common, seq: 1, operation: 'candidate.queued', bytes: Buffer.byteLength(patch), agentId: 'author' },
    { ...common, seq: 2, operation: 'peer.read-patch', agentId: 'reader' },
    { ...common, seq: 3, operation: 'peer.review', agentId: 'reader' },
    { ...common, seq: 4, operation: 'train.returned', officialJob: 0, score: 50, agentId: 'author' },
  ].map(record => JSON.stringify(record)).join('\n') + '\n');
  const viewer = await createTraceReader({ root });
  const [{ id }] = await viewer.listRuns();
  const events = (await viewer.events(id, { type: 'research', query: 'candidate-9' })).events;
  assert.equal(events.length, 4);
  const review = await viewer.detail(id, events.find(event => event.operation === 'peer.review').id);
  assert.deepEqual(review.research.related.map(event => event.label), ['candidate.queued', 'peer.read-patch', 'train.returned']);
  assert.equal(review.files.find(file => file.path === path).identity, 'sha256:' + sha256);
  assert.equal((await viewer.file(id, path, { identity: 'sha256:' + sha256 })).text, patch);
  const { exportDemoData } = await import(new URL('../../website/scripts/build-trace-demo.mjs', import.meta.url).href);
  const demo = await exportDemoData({ root, sanitize: true });
  const archivedReview = demo.records[id][events.find(event => event.operation === 'peer.review').id];
  assert.notEqual(demo.files[id][path].text, patch);
  for (const files of [archivedReview.research.files, archivedReview.files]) {
    const reference = files.find(file => file.path === path);
    assert.equal(reference.status, 'unavailable');
    assert.equal(reference.identity, undefined);
  }
  await writeFile(join(root, path), patch.replace('example', 'changed'));
  await assert.rejects(viewer.file(id, path, { identity: 'sha256:' + sha256 }), { status: 409 });
  assert.equal((await viewer.detail(id, events[0].id)).research.files[0].status, 'version-changed');
});

test('AutoResearch candidate inspection retains train and final across long review and derivative histories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'research-viewer-reviews-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ runtimeId: 'r', config: { schemaVersion: 1 } }));
  const sha256 = 'c'.repeat(64);
  const entries = [
    ...['candidate.queued', 'train.returned', 'peer.read-patch', 'peer.review'].map(operation => ({ operation })),
    ...Array.from({ length: 99 }, (_, index) => ({ operation: 'candidate.built-on', candidate: `candidate-${index + 2}`,
      sha256: index.toString(16).padStart(64, '0'), basedOn: 'candidate-1', basedOnSha256: sha256 })),
    ...Array.from({ length: 120 }, () => ({ operation: 'peer.review' })),
    { operation: 'final.selected' }, { operation: 'final.returned' },
  ];
  await writeFile(join(root, 'research-events.jsonl'), entries.map((entry, index) => JSON.stringify({
    type: 'research', runtimeId: 'r', candidate: 'candidate-1', sha256, ...entry,
    at: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(), seq: index + 1,
  })).join('\n') + '\n');
  const viewer = await createTraceReader({ root });
  const [{ id }] = await viewer.listRuns();
  const { events } = await viewer.events(id, { type: 'research', query: 'candidate.queued' });
  const { research } = await viewer.detail(id, events[0].id);
  assert.equal(research.relatedTotal, entries.length - 1);
  assert.equal(research.related.length, 100);
  assert.deepEqual(research.related.slice(0, 3).map(event => event.label), ['train.returned', 'peer.read-patch', 'peer.review']);
  assert.deepEqual(research.related.slice(-2).map(event => event.label), ['final.selected', 'final.returned']);
});
