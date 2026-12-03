import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createTraceReader } from "../src/trace-viewer/reader.mjs";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "anyswarm-report-viewer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function report(runId: string, overrides: Record<string, unknown> = {}) {
  return {
    runId, harness: { id: "report-only", apiVersion: 1 }, outcome: "completed",
    reason: "The Harness completed its work", artifacts: [], cleanup: { status: "complete" },
    ...overrides,
  };
}

async function saveReport(directory: string, value = report(basename(directory))) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "project-run.json"), JSON.stringify(value));
}

async function saveRuntime(directory: string, runtimeId: string) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "runtime.json"), JSON.stringify({
    runtimeId, status: "closed", cleanup: "complete", config: { schemaVersion: 1 },
  }));
}

test("a successful report-only Harness keeps its arbitrary result and recorded verification", async t => {
  const root = await fixture(t);
  const result = { delivery: { channel: "beta-east", files: ["delivery.txt"] }, accepted: true };
  const acceptance = { status: "passed", channel: "beta-east" };
  const exported = { status: "complete", receipt: { files: 1 } };
  await saveReport(join(root, "success"), report("success", { result, acceptance, export: exported }));
  const reader = await createTraceReader({ root });
  const [run] = await reader.listRuns();
  assert.equal(run.id, "/harness/success");
  assert.equal(run.kind, "harness");
  assert.equal(run.runId, "success");
  assert.equal(run.harness, "report-only");
  assert.equal(run.status, "completed");
  assert.equal(run.cleanup, "complete");
  for (const key of ["runtimeId", "agentCount", "startedAt", "endedAt", "latestAt"]) {
    assert.equal(Object.hasOwn(run, key), false, `a report must not invent ${key}`);
  }
  const summary = await reader.summary(run.id);
  assert.equal(summary.kind, "harness");
  for (const key of ["runtimeId", "agentCount", "startedAt", "endedAt", "latestAt"]) {
    assert.equal(Object.hasOwn(summary, key), false, `a report summary must not invent ${key}`);
  }
  assert.equal(summary.outcome.status, "completed");
  assert.deepEqual(summary.outcome.result, result);
  assert.equal(summary.outcome.report, "project-run.json");
  assert.deepEqual(summary.export, exported);
  assert.deepEqual(summary.verification.acceptance, acceptance);
  assert.deepEqual(summary.files.map(file => file.path), ["project-run.json"]);
  assert.equal(summary.linkedRuntime, undefined);
  assert.match(summary.gaps[0].message, /No Runtime identity was recorded/);
  assert.equal(JSON.parse((await reader.file(run.id, "project-run.json")).text).runId, "success");
});

test("a pre-Runtime failure retains its reason, failure details and pending cleanup", async t => {
  const root = await fixture(t);
  const failure = { code: "INVALID_RUN_CONFIGURATION", message: "Configure the requested model" };
  const cleanup = { status: "pending", pending: ["harness-cleanup-unconfirmed"] };
  await saveReport(join(root, "failure"), report("failure", {
    outcome: "failed", reason: "Model configuration is missing", failure, cleanup,
    export: { status: "pending" },
  }));
  const reader = await createTraceReader({ root });
  const [run] = await reader.listRuns();
  assert.equal(run.status, "failed");
  assert.equal(run.cleanup, "pending");
  const summary = await reader.summary(run.id);
  assert.equal(summary.outcome.reason, "Model configuration is missing");
  assert.deepEqual(summary.outcome.failure, failure);
  assert.deepEqual(summary.pendingResources, cleanup);
  assert.equal(summary.export.status, "pending");
  assert.equal(summary.outcome.result, undefined);
});

test("a report-only link has empty evidence pages and still validates evidence requests", async t => {
  const root = await fixture(t);
  await saveReport(join(root, "run"));
  const reader = await createTraceReader({ root });
  const id = "/harness/run";
  const first = await reader.events(id);
  assert.deepEqual(first.events, []);
  assert.equal(first.hasMore, false);
  assert.equal(first.total, 0);
  assert.deepEqual((await reader.events(id, { cursor: first.cursor })).events, []);
  assert.deepEqual((await reader.events(id, { cursor: "latest" })).events, []);
  const timeline = await reader.timeline(id);
  assert.deepEqual(timeline.spans, []);
  assert.deepEqual(timeline.points, []);
  await assert.rejects(reader.events(id, { cursor: "malformed" }), { status: 400 });
  await assert.rejects(reader.timeline(id, { from: 2, to: 1 }), { status: 400 });
  await assert.rejects(reader.detail(id, "unrecorded"), { status: 404 });
});

test("a report at the configured root and nested reports have stable distinct IDs", async t => {
  const root = await fixture(t);
  const name = basename(root);
  await saveReport(root, report(name, { result: { runtimeId: "root-runtime" } }));
  await saveReport(join(root, name), report(name, {
    harness: { id: "same-name-child", apiVersion: 1 }, result: { runtimeId: "child-runtime" },
  }));
  await saveReport(join(root, "nested", "cancelled"), report("cancelled", { outcome: "cancelled" }));
  const reader = await createTraceReader({ root });
  const ids = (await reader.listRuns()).map(run => run.id).sort();
  assert.deepEqual(ids, ["/harness", `/harness/${name}`, "/harness/nested/cancelled"].sort());
  assert.equal((await reader.summary("/harness")).harness, "report-only");
  assert.equal((await reader.summary("/harness")).runId, name);
  assert.equal((await reader.summary(`/harness/${name}`)).harness, "same-name-child");
  assert.equal((await reader.summary("/harness/nested/cancelled")).status, "cancelled");

  await saveRuntime(join(root, "root-runtime"), "root-runtime");
  await saveRuntime(join(root, name, "child-runtime"), "child-runtime");
  assert.deepEqual((await reader.listRuns()).map(run => run.id).sort(), [
    "/harness/nested/cancelled", "root-runtime", `${name}/child-runtime`,
  ].sort());
  assert.deepEqual((await reader.summary("/harness")).linkedRuntime, { id: "root-runtime", runtimeId: "root-runtime" });
  assert.deepEqual((await reader.summary(`/harness/${name}`)).linkedRuntime, {
    id: `${name}/child-runtime`, runtimeId: "child-runtime",
  });
  assert.equal((await reader.summary("root-runtime")).harness, "report-only");
  assert.equal((await reader.summary(`${name}/child-runtime`)).harness, "same-name-child");
});

test("a later matching Runtime takes the list row while the original report link remains readable", async t => {
  const root = await fixture(t);
  const result = {
    runtimeId: "runtime-a", business: { output: "# Ready" },
    delivery: { channel: "beta-east", attempts: [1, 2], accepted: true, optional: null },
  };
  await saveReport(join(root, "run"), report("run", {
    result, failure: null,
    cleanup: { status: "complete", receipt: { runtimeId: "runtime-a" } },
  }));
  const reader = await createTraceReader({ root });
  const [original] = await reader.listRuns();
  assert.equal(original.id, "/harness/run");
  assert.match((await reader.summary(original.id)).gaps[0].message, /No Runtime record found for the identity/);
  await saveRuntime(join(root, "run", "runtime-a"), "runtime-a");
  assert.deepEqual((await reader.listRuns()).map(run => run.id), ["run/runtime-a"]);
  const reportSummary = await reader.summary(original.id);
  assert.deepEqual(reportSummary.linkedRuntime, { id: "run/runtime-a", runtimeId: "runtime-a" });
  assert.deepEqual(reportSummary.gaps, []);
  assert.equal(reportSummary.outcome.result.business.output, "# Ready");
  assert.equal(JSON.parse((await reader.file(original.id, "project-run.json")).text).runId, "run");
  const runtimeSummary = await reader.summary("run/runtime-a");
  assert.equal(runtimeSummary.runtimeId, "runtime-a");
  assert.equal(runtimeSummary.outcome.status, "completed");
  assert.equal(runtimeSummary.outcome.output, "# Ready");
  assert.deepEqual(runtimeSummary.outcome.result, result);
  assert.equal(runtimeSummary.outcome.reason, "The Harness completed its work");
  assert.equal(runtimeSummary.outcome.failure, null);

  const failure = { code: "DELIVERY_REJECTED", message: "The reviewer rejected the delivery" };
  await saveReport(join(root, "run"), report("run", {
    outcome: "failed", reason: "Delivery was rejected", result, failure,
  }));
  const failedSummary = await reader.summary("run/runtime-a");
  assert.equal(failedSummary.outcome.status, "failed");
  assert.equal(failedSummary.outcome.reason, "Delivery was rejected");
  assert.deepEqual(failedSummary.outcome.result, result);
  assert.deepEqual(failedSummary.outcome.failure, failure);
});

test("a cleanup receipt alone can associate a unique direct-child Runtime", async t => {
  const root = await fixture(t);
  await saveReport(join(root, "run"), report("run", {
    cleanup: { status: "complete", receipt: { runtimeId: "runtime-a" } },
  }));
  await saveRuntime(join(root, "run", "recorded-runtime"), "runtime-a");
  const reader = await createTraceReader({ root });
  assert.deepEqual((await reader.listRuns()).map(run => run.id), ["run/recorded-runtime"]);
  assert.deepEqual((await reader.summary("/harness/run")).linkedRuntime, {
    id: "run/recorded-runtime", runtimeId: "runtime-a",
  });
});

test("unrelated, conflicting and non-direct Runtime records do not hide Harness reports", async t => {
  const root = await fixture(t);
  await saveReport(join(root, "unrelated"), report("unrelated", { result: { metadata: { runtimeId: "a" } } }));
  await saveRuntime(join(root, "unrelated", "a"), "a");
  await saveReport(join(root, "conflict"), report("conflict", {
    result: { runtimeId: "b" }, cleanup: { status: "complete", receipt: { runtimeId: "other" } },
  }));
  await saveRuntime(join(root, "conflict", "b"), "b");
  await saveReport(join(root, "nested"), report("nested", { result: { runtimeId: "c" } }));
  await saveRuntime(join(root, "nested", "extra", "c"), "c");
  const reader = await createTraceReader({ root });
  assert.deepEqual((await reader.listRuns()).map(run => run.id).sort(), [
    "/harness/unrelated", "unrelated/a", "/harness/conflict", "conflict/b", "/harness/nested", "nested/extra/c",
  ].sort());
  for (const [run, explanation] of [
    ["unrelated", /No Runtime identity was recorded/],
    ["conflict", /invalid or conflicting Runtime identities/],
    ["nested", /not recorded directly under this Harness Run/],
  ] as const) {
    const summary = await reader.summary(`/harness/${run}`);
    assert.equal(summary.linkedRuntime, undefined);
    assert.match(summary.gaps[0].message, explanation);
  }
  assert.equal((await reader.summary("conflict/b")).outcome.status, "unknown");
  assert.equal((await reader.summary("nested/extra/c")).outcome.status, "unknown");
});

test("duplicate Runtime identities anywhere in the root cannot claim one Harness outcome", async t => {
  const root = await fixture(t);
  await saveReport(join(root, "run"), report("run", { result: { runtimeId: "shared" } }));
  await saveRuntime(join(root, "run", "first"), "shared");
  const reader = await createTraceReader({ root });
  for (const duplicate of ["another-run/archived", "run/second"]) {
    await saveRuntime(join(root, duplicate), "shared");
    assert.deepEqual((await reader.listRuns()).map(run => run.id).sort(), ["/harness/run", "run/first", duplicate].sort());
    const summary = await reader.summary("/harness/run");
    assert.equal(summary.linkedRuntime, undefined);
    assert.match(summary.gaps[0].message, /Multiple Runtime records share the identity/);
    for (const id of ["run/first", duplicate]) {
      assert.equal((await reader.summary(id)).outcome.status, "unknown");
    }
    await rm(join(root, duplicate), { recursive: true });
  }
});

test("invalid report identity or schema never hides valid Runtime evidence", async t => {
  const root = await fixture(t);
  const invalid = [
    report("different-run", { result: { runtimeId: "r" } }),
    report("case-1", { harness: { id: "report-only", apiVersion: 2 }, result: { runtimeId: "r" } }),
    report("case-2", { harness: { id: 7, apiVersion: 1 }, result: { runtimeId: "r" } }),
    report("case-3", { outcome: "running", result: { runtimeId: "r" } }),
  ];
  for (const [index, value] of invalid.entries()) {
    await saveReport(join(root, `case-${index}`), value);
    await saveRuntime(join(root, `case-${index}`, "r"), "r");
  }
  const reader = await createTraceReader({ root });
  assert.deepEqual((await reader.listRuns()).map(run => run.id).sort(), invalid.map((_, index) => `case-${index}/r`));
  for (const [index] of invalid.entries()) {
    assert.equal((await reader.summary(`case-${index}/r`)).outcome.status, "unknown");
  }
});

test("a report grants access only to project-run.json, never its mentioned file paths", async t => {
  const root = await fixture(t);
  const run = join(root, "run");
  const outside = join(root, "private.txt");
  await writeFile(outside, "outside-secret");
  await saveReport(run, report("run", {
    artifacts: [{ path: outside }, { path: "delivery.txt" }],
    result: { reportPath: outside, business: { output: "completed" } },
  }));
  await writeFile(join(run, "delivery.txt"), "unrecorded-artifact-secret");
  const reader = await createTraceReader({ root });
  const id = "/harness/run";
  assert.deepEqual((await reader.summary(id)).files.map(file => file.path), ["project-run.json"]);
  assert.equal(JSON.parse((await reader.file(id, "project-run.json")).text).runId, "run");
  for (const path of ["delivery.txt", "../private.txt", outside, "./project-run.json", "subdir/../project-run.json"]) {
    await assert.rejects(reader.file(id, path), { status: 403 });
  }
  await assert.rejects(reader.summary("/harness/../run"));
});

test("symlinked reports, linked reports and symlinked report directories are not discovered", async t => {
  const root = await fixture(t);
  const outside = await fixture(t);
  await saveReport(join(outside, "symlinked"), report("symlinked"));
  await mkdir(join(root, "symlinked"));
  await symlink(join(outside, "symlinked", "project-run.json"), join(root, "symlinked", "project-run.json"));
  await saveReport(join(outside, "hardlinked"), report("hardlinked"));
  await mkdir(join(root, "hardlinked"));
  await link(join(outside, "hardlinked", "project-run.json"), join(root, "hardlinked", "project-run.json"));
  await saveReport(join(outside, "directory-link"), report("directory-link"));
  await symlink(join(outside, "directory-link"), join(root, "directory-link"));
  await saveRuntime(join(root, "normal-runtime"), "normal-runtime");
  const reader = await createTraceReader({ root });
  assert.deepEqual((await reader.listRuns()).map(run => run.id), ["normal-runtime"]);
  for (const name of ["symlinked", "hardlinked", "directory-link"]) {
    await assert.rejects(reader.summary(`/harness/${name}`));
    await assert.rejects(reader.file(`/harness/${name}`, "project-run.json"));
  }
});

test("nonregular, malformed and oversized reports do not block discovery of other Runs", { timeout: 5_000 }, async t => {
  const root = await fixture(t);
  await mkdir(join(root, "directory", "project-run.json"), { recursive: true });
  await mkdir(join(root, "fifo"));
  execFileSync("mkfifo", [join(root, "fifo", "project-run.json")]);
  await mkdir(join(root, "malformed"));
  await writeFile(join(root, "malformed", "project-run.json"), "{\"runId\":");
  await saveReport(join(root, "oversized"), report("oversized", { result: "x".repeat(8 * 1024 * 1024) }));
  await saveReport(join(root, "valid"));
  const reader = await createTraceReader({ root });
  assert.deepEqual((await reader.listRuns()).map(run => run.id), ["/harness/valid"]);
});

test("a report replaced by an outside symlink after discovery is not served through its old ID", async t => {
  const root = await fixture(t);
  const outside = await fixture(t);
  await saveReport(join(root, "run"));
  await saveReport(join(outside, "run"), report("run", { result: "outside-secret" }));
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  await rm(join(root, "run", "project-run.json"));
  await symlink(join(outside, "run", "project-run.json"), join(root, "run", "project-run.json"));
  await assert.rejects(reader.summary(id));
  await assert.rejects(reader.file(id, "project-run.json"));
  assert.deepEqual(await reader.listRuns(), []);
});

test("a missing configured root becomes ready and discovers the first saved Harness report", async t => {
  const parent = await fixture(t);
  const root = join(parent, "not-created", "runs");
  const reader = await createTraceReader({ root });
  assert.equal(reader.root, root);
  assert.equal(reader.rootStatus, "missing");
  assert.deepEqual(await reader.listRuns(), []);
  await saveReport(join(root, "first-run"));
  assert.deepEqual((await reader.listRuns()).map(run => run.id), ["/harness/first-run"]);
  assert.equal(reader.rootStatus, "ready");
  assert.equal((await reader.summary("/harness/first-run")).outcome.status, "completed");
});
