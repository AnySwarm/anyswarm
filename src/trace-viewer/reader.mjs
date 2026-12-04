import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { constants } from "node:fs";
import { open, realpath, lstat, readdir } from "node:fs/promises";
import { resolve, relative, join, basename, dirname, isAbsolute, sep } from "node:path";

const version = 1;
const maxLineBytes = 8 * 1024 * 1024;
const maxBodyBytes = 1024 * 1024;
const timelineLimit = 1000;
const searchFieldLimit = 256;
// Startup anchors remain visible independently of the bounded recent history.
function configurationSummary(records = []) {
  const prompt = records.findIndex(record => record.type === "startup-prompt-parameter");
  let ready = records.findIndex(record => record.type === "session-configuration" && record.status === "observed");
  if (ready < 0) ready = records.findIndex(record => record.type === "session-configuration");
  const startup = new Set([prompt, ready].filter(index => index >= 0));
  const recent = [];
  for (let index = records.length - 1; index >= 0 && recent.length < 100; index--) {
    if (!startup.has(index)) recent.push(index);
  }
  return [...startup, ...recent].sort((left, right) => left - right)
    .map(index => startup.has(index) ? { ...records[index], startupEvidence: true } : records[index]);
}

function localWorkerSummary(worker) {
  if (!worker || typeof worker !== "object" || Array.isArray(worker)) return undefined;
  return Object.fromEntries(["reference", "id", "protocol", "executor", "version", "executorDigest",
    "sdkVersion", "sdkDigest", "fingerprint", "source"].filter(key => typeof worker[key] === "string")
    .map(key => [key, worker[key]]));
}

const needsAttention = (event) => /fail|error|unknown|reject|interrupt|abort/i.test(event.status);
const lifecycleKinds = new Set(["spawn", "stop", "event", "runtime", "session-archive", "lifecycle"]);
const searchName = (value) => typeof value === "string" ? value.slice(0, searchFieldLimit) : undefined;
const timestamp = (value) => typeof value === "number" ? value : Date.parse(value);
const timelineStart = (item) => timestamp(item.time ?? item.startedAt);
const compareTimeline = (left, right) => {
  const a = timelineStart(left);
  const b = timelineStart(right);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number(Number.isFinite(a)) - Number(Number.isFinite(b));
  return a - b || (left.kind === "research" && right.kind === "research" ? (left.sequence ?? 0) - (right.sequence ?? 0) : 0) || left.id.localeCompare(right.id);
};
const missing = (error) => error.code === "ENOENT" || error.code === "ENOTDIR";
const identity = (record) =>
  record.agentId ??
  record.botId ??
  record.caller?.agentId ??
  record.caller?.botId;
const recordId = (source) =>
  Buffer.from(`${source.path}\0${source.offset}\0${source.digest ?? source.identityDigest}`).toString("base64url");
const inside = (root, path) => path === root || path.startsWith(root + sep);

function failure(message, status = 400) {
  return Object.assign(new Error(message), { status, statusCode: status });
}

const darwin = process.platform === "darwin";

async function openedFilePath(handle) {
  if (!darwin) return realpath(`/proc/self/fd/${handle.fd}`);
  // Use the inherited descriptor, not the original pathname. Darwin fcntl(2)
  // F_GETPATH is 50, with a MAXPATHLEN (1024-byte) output buffer.
  return new Promise((resolvePath, reject) => {
    const helper = spawn("/usr/bin/perl", ["-e", String.raw`
      open(my $file, "<&=3") or exit 1;
      my $path = "\0" x 1024;
      defined fcntl($file, 50, $path) or exit 1;
      $path =~ s/\x00.*\z//s;
      print $path;
    `], { stdio: ["ignore", "pipe", "ignore", handle.fd], env: { PATH: "/usr/bin:/bin" },
      signal: AbortSignal.timeout(2000) });
    const chunks = [];
    helper.stdout.on("data", chunk => chunks.push(chunk));
    helper.once("error", () => reject(failure("Could not verify the opened file path", 403)));
    helper.once("close", code => {
      const path = Buffer.concat(chunks).toString("utf8");
      if (code !== 0 || !isAbsolute(path)) reject(failure("Could not verify the opened file path", 403));
      else resolvePath(path);
    });
  });
}

/** Reads only files under a configured root, including after an open races with a rename. */
async function safeOpen(root, name) {
  if (typeof name !== "string" || name.includes("\0") || isAbsolute(name))
    throw failure("Expected a relative Run path");
  const target = resolve(root, name);
  if (!inside(root, target))
    throw failure("Path escapes the Run directory", 403);
  let current = root;
  for (const part of relative(root, target).split(sep).filter(Boolean)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink())
      throw failure("Symbolic links are outside the read boundary", 403);
  }
  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_NONBLOCK | (darwin ? 0x20000000 : constants.O_NOFOLLOW),
  );
  try {
    const openedPath = await openedFilePath(handle);
    if (!inside(root, openedPath))
      throw failure("Opened file escapes the Run directory", 403);
    const stat = await handle.stat();
    if (!stat.isFile()) throw failure("Expected a regular file");
    if (stat.nlink > 1)
      throw failure("Hard links are outside the read boundary", 403);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function recordedSha256(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

function fileStatSignature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(":");
}

/** Hash the complete descriptor, collecting only the returned range from those same bytes. */
async function readVerifiedFile(handle, stat, digest, expectedSize, offset = 0, limit = 0) {
  const total = Number(stat.size);
  if (!Number.isSafeInteger(total) || Number.isSafeInteger(expectedSize) && total !== expectedSize) return;
  const content = Buffer.alloc(Math.max(0, Math.min(limit, total - offset)));
  const chunk = Buffer.alloc(Math.min(total, 64 * 1024));
  const hash = createHash("sha256");
  for (let position = 0; position < total;) {
    const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, total - position), position);
    if (!bytesRead) return;
    hash.update(chunk.subarray(0, bytesRead));
    const start = Math.max(position, offset);
    const end = Math.min(position + bytesRead, offset + content.length);
    if (end > start) chunk.copy(content, start - offset, start - position, end - position);
    position += bytesRead;
  }
  if (hash.digest("hex") !== digest ||
      fileStatSignature(await handle.stat({ bigint: true })) !== fileStatSignature(stat)) return;
  return { content, total };
}

/** The caller supplies up to three lookahead bytes to finish a UTF-8 character. */
export function utf8FilePage(bytes, limit) {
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

function fileSourceIdentity(path, stat) {
  return createHash("sha256").update(JSON.stringify([path, stat.dev, stat.ino, stat.birthtimeMs, stat.mtimeMs, stat.size])).digest("hex");
}

const fileEvidenceGaps = {
  "version-changed": "Archived file version changed",
  missing: "Archived file is missing",
  unavailable: "Archived file cannot be verified",
  "record-mismatch": "File identity or version does not match recorded evidence",
};

async function readBytes(
  root,
  path,
  offset = 0,
  length = maxBodyBytes,
  expected,
) {
  const handle = await safeOpen(root, path);
  try {
    const stat = await handle.stat();
    const total = stat.size;
    if (
      expected &&
      (expected.invalid ||
        expected.inode !== stat.ino ||
        expected.device !== stat.dev ||
        offset + expected.length > total ||
        (expected.modifiedAt !== undefined &&
          expected.modifiedAt !== stat.mtimeMs))
    ) {
      throw failure(
        "Record source changed or was replaced. Reopen the Viewer to rebuild its index",
        409,
      );
    }
    const buffer = Buffer.alloc(Math.max(0, Math.min(length, total - offset)));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const content = buffer.subarray(0, bytesRead);
    if (
      expected?.digest &&
      createHash("sha256").update(content).digest("hex") !== expected.digest
    ) {
      throw failure(
        "Record source changed or was replaced. Reopen the Viewer to rebuild its index",
        409,
      );
    }
    return {
      text: content.toString("utf8"),
      total,
      bytesRead,
      inode: stat.ino,
      device: stat.dev,
      modifiedAt: stat.mtimeMs,
    };
  } finally {
    await handle.close();
  }
}

async function readJSON(root, path) {
  try {
    const data = await readBytes(root, path, 0, maxLineBytes);
    if (data.total > maxLineBytes)
      throw failure("Metadata exceeds the 8 MiB read limit");
    return JSON.parse(data.text);
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

function validProjectReport(report, directory) {
  return report && report.runId === basename(directory) &&
    report.harness?.apiVersion === 1 && typeof report.harness.id === "string" &&
    report.harness.id.length > 0 && ["completed", "failed", "cancelled"].includes(report.outcome);
}

function projectRuntimeId(report) {
  const values = [report.result?.runtimeId, report.cleanup?.receipt?.runtimeId]
    .filter(value => value !== undefined);
  if (!values.length || values.some(value => typeof value !== "string" || !value)) return undefined;
  return new Set(values).size === 1 ? values[0] : undefined;
}

function projectSummary({ id, report, linkedRuntime, runtimeGap }) {
  const result = report.result;
  const output = typeof result?.business === "string" ? result.business : result?.business?.output;
  const cleanup = ["complete", "pending"].includes(report.cleanup?.status) ? report.cleanup.status : "unknown";
  return {
    id, kind: "harness", runId: report.runId, harness: report.harness.id,
    label: report.harness.id, status: report.outcome, cleanup,
    outcome: {
      status: report.outcome, report: "project-run.json",
      ...(typeof report.reason === "string" ? { reason: report.reason } : {}),
      ...(Object.hasOwn(report, "result") ? { result } : {}),
      ...(Object.hasOwn(report, "failure") ? { failure: report.failure } : {}),
      ...(Object.hasOwn(report, "artifacts") ? { artifacts: report.artifacts } : {}),
      ...(typeof output === "string" ? { output } : {}),
    },
    export: report.export ?? { status: "not-recorded" },
    verification: {
      artifactVerification: result?.artifactVerification ?? result?.report?.artifactVerification ?? { status: "not-recorded" },
      acceptance: report.acceptance ?? { status: "not-recorded" },
    },
    pendingResources: report.cleanup,
    ...(linkedRuntime ? { linkedRuntime } : {}),
    files: [{ path: "project-run.json", kind: "harness", label: "Harness Run report" }],
    // Empty evidence collections preserve API compatibility, not zero-runtime metrics.
    agents: [], members: [], spans: [], points: [], relations: [], serviceStates: [],
    gaps: linkedRuntime ? [] : [{ kind: "runtime-not-associated", message: runtimeGap }],
  };
}

async function readProjectOutcome(root, runtimeDirectory, runtimeId) {
  const projectDirectory = dirname(runtimeDirectory);
  if (!inside(root, projectDirectory) || typeof runtimeId !== "string")
    return undefined;
  const name = "project-run.json";
  let report;
  try {
    report = await readJSON(root, relative(root, join(projectDirectory, name)));
  } catch (error) {
    // An optional report must not hide the Runtime evidence.
    if (error instanceof SyntaxError || error.status || ["EACCES", "EPERM"].includes(error.code))
      return undefined;
    throw error;
  }
  if (!validProjectReport(report, projectDirectory)) return undefined;
  const result = report.result;
  if (projectRuntimeId(report) !== runtimeId) return undefined;

  const output = typeof result?.business === "string" ? result.business : result?.business?.output;
  const businessFailure = result?.businessFailure?.message ?? report.failure?.message;
  const cleanup = report.cleanup?.status;
  return {
    harness: typeof report.harness.id === "string" ? report.harness.id : undefined,
    collaboration: result?.collaboration ?? result?.report?.collaboration,
    verification: { artifactVerification: result?.artifactVerification ?? result?.report?.artifactVerification ?? { status: "not-recorded" }, acceptance: report.acceptance ?? { status: "not-recorded" } },
    export: report.export,
    outcome: {
      status: report.outcome,
      report: name,
      ...(typeof report.reason === "string" ? { reason: report.reason } : {}),
      ...(Object.hasOwn(report, "result") ? { result } : {}),
      ...(Object.hasOwn(report, "failure") ? { failure: report.failure } : {}),
      ...(Object.hasOwn(report, "artifacts") ? { artifacts: report.artifacts } : {}),
      ...(typeof output === "string" ? { output: output.slice(0, 4000) } : {}),
      ...(typeof businessFailure === "string" ? { businessFailure: businessFailure.slice(0, 1000) } : {}),
      ...(["complete", "pending"].includes(cleanup) ? { cleanup } : {}),
    },
  };
}

function encodeCursor(positions) {
  return deflateRawSync(
    Buffer.from(JSON.stringify({ v: version, positions })),
  ).toString("base64url");
}

function decodeCursor(value) {
  if (!value) return {};
  if (typeof value !== "string" || value.length > 2 * 1024 * 1024)
    throw failure("Invalid cursor");
  try {
    const cursor = JSON.parse(
      inflateRawSync(Buffer.from(value, "base64url"), {
        maxOutputLength: 2 * 1024 * 1024,
      }).toString(),
    );
    if (
      cursor.v !== version ||
      !cursor.positions ||
      Array.isArray(cursor.positions)
    )
      throw Error();
    for (const [path, offset] of Object.entries(cursor.positions)) {
      if (
        typeof path !== "string" ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw Error();
    }
    return cursor.positions;
  } catch {
    throw failure("Invalid cursor");
  }
}

function collaborationEnvelopes(message) {
  if (message?.role !== "user" || !Array.isArray(message.content)) return [];
  const envelopes = [];
  for (const block of message.content) {
    if (
      !["text", "input_text"].includes(block?.type) ||
      typeof block.text !== "string"
    )
      continue;
    try {
      const value = JSON.parse(block.text);
      if (
        value &&
        typeof value.id === "string" &&
        ["message", "result"].includes(value.kind) &&
        typeof value.from === "string"
      )
        envelopes.push(value);
    } catch {
      /* Ordinary user text is not a collaboration envelope. */
    }
  }
  return envelopes;
}

async function completeModelHeader(root, path, prefix) {
  if (!prefix.total) return undefined;
  let header;
  try {
    if (prefix.total <= prefix.bytesRead) {
      header = JSON.parse(prefix.text);
    } else {
      // Core v1 terminates a completed request with a newline. Large request bodies stay lazy.
      const tail = await readBytes(
        root,
        path,
        Math.max(0, prefix.total - 64),
        64,
      );
      if (!tail.text.endsWith("}\n")) return undefined;
      const boundary = prefix.text.indexOf('"before":');
      if (boundary < 0) return undefined;
      const text =
        prefix.text.slice(0, boundary).trim().replace(/,$/, "") + "}";
      header = JSON.parse(text);
    }
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const agentId = header.agentId ?? header.botId;
  if (
    typeof agentId !== "string" ||
    !agentId ||
    typeof header.requestId !== "string" ||
    !header.requestId ||
    typeof header.startedAt !== "string" ||
    !Number.isFinite(Date.parse(header.startedAt))
  )
    return undefined;
  return header;
}

/** A rebuildable metadata index. Bodies remain in the source Run and load on demand. */
class RunIndex {
  constructor(path, id, root) {
    this.path = path;
    this.id = id;
    this.root = root;
    this.sources = new Map();
    this.byId = new Map();
    this.agents = new Map();
    this.gaps = [];
    this.gapKeys = new Set();
    this.spans = [];
    this.researchPoints = [];
    this.researchCandidates = new Map();
    this.inputObservations = [];
    this.sessionToolResults = [];
    this.relations = [];
    this.members = [];
    this.configurationRecords = new Map();
    this.fileVersionChecks = new Map();
    this.profileDefinitions = new Map();
    this.serviceProofs = new Map();
    this.instanceEvidence = new Map();
    this.serviceStarts = new Map();
    this.stateExports = new Map();
    this.serviceStates = [];
    this.coreAgents = new Set();
    this.inputs = new Map();
    this.agentEvents = new Map();
    this.collaborationCalls = [];
    this.envelopes = [];
    this.nativeStarts = new Map();
    this.files = new Map();
    this.modelDirectories = new Map();
    this.total = 0;
    this.hasNative = false;
    this.bytesRead = 0;
    this.updateQueue = Promise.resolve();
  }

  gap(kind, message, extra = {}) {
    const key = JSON.stringify([kind, message, extra]);
    if (!this.gapKeys.has(key)) {
      this.gapKeys.add(key);
      this.gaps.push({ kind, message, ...extra });
    }
  }

  agent(id) {
    if (!id) return undefined;
    if (!this.agents.has(id))
      this.agents.set(id, {
        id,
        label: id,
        execution: "unknown",
        cleanup: "unknown",
        inputs: "unknown",
      });
    return this.agents.get(id);
  }

  add(record, source, overrides = {}) {
    if (record.runtimeId && record.runtimeId !== this.report.runtimeId) {
      this.gap("runtime-mismatch", "Record belongs to a different Runtime", {
        path: source.path,
        line: source.line,
      });
      return;
    }
    const agentId = overrides.agentId ?? identity(record);
    const eventType = record.eventType ?? record.event?.type;
    const kind =
      overrides.kind ??
      (record.type === "native"
        ? eventType?.startsWith("tool_")
          ? "tool"
          : "execution"
        : (record.type ?? "service"));
    const time =
      record.workerAt ?? record.at ?? record.startedAt ?? record.timestamp;
    const sessionTools =
      overrides.kind === "session" &&
      (record.message?.role === "toolResult" ||
        (Array.isArray(record.message?.content) &&
          record.message.content.some((item) => item?.type === "toolCall")));
    const event = {
      id: recordId(source),
      sourceIdentity: createHash("sha256").update(JSON.stringify([source.path, source.offset, source.device, source.inode, source.digest ?? source.modifiedAt])).digest("hex"),
      agentId,
      kind,
      type: record.type ?? kind,
      time,
      label:
        record.operation ??
        eventType ??
        (overrides.kind === "session" && record.message?.role
          ? `Session ${record.message.role}`
          : (record.type ?? kind)),
      status: record.state ?? record.phase ?? record.event?.type ?? "recorded",
      source,
      requestId: record.requestId,
      inputId: record.inputId,
      operationId: record.operationId ?? record.operation_id,
      service: searchName(record.service),
      operation: searchName(record.operation),
      toolName: searchName(record.event?.toolName ?? record.message?.toolName ?? record.input?.tool),
      ...overrides,
    };
    if (sessionTools) {
      event.kind = "tool";
      event.label =
        record.message.toolName ??
        (Array.isArray(record.message.content)
          ? record.message.content
              .filter((item) => item?.type === "toolCall")
              .map((item) => item.name)
              .join(", ")
          : "Tool result");
      event.status =
        record.message.role === "toolResult"
          ? record.message.isError
            ? "failed"
            : "returned"
          : "recorded-call";
      if (record.message.role === "toolResult" && agentId) {
        this.sessionToolResults.push({
          id: event.id,
          agentId,
          kind: "tool",
          label: record.message.toolName ?? "tool",
          time: event.time,
          status: record.message.isError ? "failed" : "returned",
          evidenceIds: [event.id],
          sourceKind: "session",
        });
      }
    }
    if (record.event?.error || record.event?.type === "error" || record.error) event.status = "failed";
    this.byId.set(event.id, event);
    if (agentId && record.requestId) {
      const key = JSON.stringify([agentId, record.type, record.requestId]);
      const evidence = this.instanceEvidence.get(key) ?? [];
      evidence.push(event.id);
      this.instanceEvidence.set(key, evidence);
    }
    this.sources.get(source.path).events.push(event);
    this.total++;
    if (event.time && (!this.startedAt || event.time < this.startedAt))
      this.startedAt = event.time;
    if (event.time && (!this.endedAt || event.time > this.endedAt))
      this.endedAt = event.time;
    const agent = this.agent(agentId);
    if (record.type === "management" && record.operation === "profile.register" && record.definition?.id) {
      this.profileDefinitions.set(record.definition.id, { ...record.definition, recordId: event.id });
    }
    if (agent && ["spawn", "profile", "profile-definition", "startup-prompt-parameter", "session-configuration", "session-resources", "session-control"].includes(record.type) ||
        agent && record.type === "session-event" && record.event?.type === "settings") {
      const observations = this.configurationRecords.get(agentId) ?? [];
      observations.push({ recordId: event.id, type: record.type, at: record.at, workerAt: record.workerAt, workerSequence: record.workerSequence,
        ...(record.type === "spawn" ? { requestId: record.requestId, profile: record.profile, profileDigest: record.profileDigest, session: record.session, writable: record.writable, collect: record.collect, forkFrom: record.forkFrom } : {}),
        ...(record.type === "startup-prompt-parameter" ? { systemPromptSha256: record.systemPromptSha256, requestId: record.requestId, profileDigest: record.profileDigest } : {}),
        ...(record.type === "session-configuration" ? { source: record.source, executor: record.executor, version: record.version, status: record.status, observedAt: record.observedAt, model: record.model, configuration: record.configuration } : {}),
        ...(record.type === "session-resources" ? { executor: record.executor, version: record.version, resources: record.resources } : {}),
        ...(record.type === "session-event" ? { operationId: record.event.operationId, configuration: record.event.configuration } : {}) });
      this.configurationRecords.set(agentId, observations);
    }
    if (kind === "research") {
      if (agent && record.operation === "peer.ready" && typeof record.label === "string")
        agent.label = searchName(record.label) ?? agent.label;
      const sha256 = recordedSha256(record.sha256);
      const candidate = typeof record.candidate === "string" && /^candidate-[1-9][0-9]*$/.test(record.candidate) ? record.candidate : undefined;
      const basedOn = typeof record.basedOn === "string" && /^candidate-[1-9][0-9]*$/.test(record.basedOn) ? record.basedOn : undefined;
      const sequence = Number.isSafeInteger(record.seq) ? record.seq : undefined;
      Object.assign(event, { candidate, sha256, basedOn, basedOnSha256: recordedSha256(record.basedOnSha256), sequence });
      if (/\.(?:unknown|failed)$/.test(record.operation ?? "")) event.status = "failed";
      if (candidate && sha256 && ["candidate.queued", "candidate.built-on"].includes(record.operation) &&
          Number.isSafeInteger(record.bytes) && record.bytes > 0 && record.bytes <= 1024 * 1024) {
        this.researchCandidates.set(candidate, {
          path: `candidates/${candidate}.patch`, kind: "artifact", bytes: record.bytes, sha256, agentId,
        });
      }
      this.researchPoints.push({
        id: event.id, agentId, kind, label: event.label, time: event.time, sequence,
        detail: [candidate, sha256, basedOn, record.basedOnSha256, record.detail, typeof record.score === "number" ? String(record.score) : undefined]
          .filter(value => typeof value === "string").join(" · ").slice(0, 540),
        status: event.status, evidenceIds: [event.id],
      });
    }
    if (record.type === "spawn" && agent) {
      this.coreAgents.add(agentId);
      if (record.profile) agent.profile = record.profile;
      if (record.parentId) agent.parentId = record.parentId;
      if (record.state === "ready") agent.ready = true;
    }
    if (record.type === "input" && agent) {
      agent.inputs = record.state;
      if (record.state === "accepted") {
        if (typeof record.requestId === "string") {
          this.inputs.set(`${agentId}:${record.requestId}`, {
            event,
            source: record.source,
          });
        }
        this.inputObservations.push({
          id: event.id,
          agentId,
          kind: "input",
          label: record.source ?? "input",
          time: event.time,
          status: record.disposition ?? "accepted",
          detail: record.mode ? `mode: ${record.mode}` : undefined,
          evidenceIds: [event.id],
        });
      }
    }
    if (
      record.type === "event" &&
      record.event &&
      Number.isInteger(record.event.seq)
    ) {
      this.agentEvents.set(`${agentId}:${record.event.seq}`, {
        event,
        nativeEvent: record.event,
      });
    }
    if (overrides.kind === "session") {
      for (const envelope of collaborationEnvelopes(record.message))
        this.envelopes.push({ envelope, event });
    }
    if (record.type === "stop" && agent && record.receipt) {
      agent.execution = record.receipt.execution ?? "unknown";
      agent.cleanup = record.receipt.cleanup ?? "unknown";
    }
    if (record.type === "native") {
      this.hasNative = true;
      this.native(record, event);
    }
    if (record.type === "trace-gap")
      this.gap("trace-gap", "Worker native event sequence has a gap", {
        evidenceId: event.id,
      });
    if (/^service-calls(?:-recovery-\d+)?\.jsonl$/.test(source.path)) this.service(record, event);
    if (source.path === "service-states.jsonl" && typeof record.serviceId === "string") {
      this.stateExports.set(event.id, { ...record, evidenceId: event.id });
      event.label = `${record.serviceId} state export`;
      event.status = record.status;
      event.service = searchName(record.serviceId);
      event.time = record.exportEndedAt;
    }
    return event;
  }

  native(record, event) {
    const type = record.eventType;
    const agent = this.agent(event.agentId);
    const key = type?.startsWith("tool_")
      ? `${event.agentId}:tool:${record.event?.toolCallId}`
      : `${event.agentId}:execution`;
    if (type === "agent_start" || type === "tool_execution_start") {
      const preview =
        type === "tool_execution_start" && record.event?.args
          ? String(
              record.event.args.path ??
                record.event.args.command ??
                JSON.stringify(record.event.args),
            ).slice(0, 140)
          : undefined;
      this.nativeStarts.set(key, preview ? { ...event, detail: preview } : event);
      if (type === "agent_start") agent.execution = "running";
    }
    if (type === "agent_settled" || type === "tool_execution_end") {
      const start = this.nativeStarts.get(key);
      if (start) {
        this.spans.push({
          id: start.id,
          agentId: event.agentId,
          kind: event.kind,
          label: record.event?.toolName ?? event.label,
          startedAt: start.time,
          endedAt: event.time,
          status:
            type === "agent_settled"
              ? (record.outcome ?? "unknown")
              : record.event?.isError
                ? "failed"
                : "settled",
          ...(start.detail ? { detail: start.detail } : {}),
          evidenceIds: [start.id, event.id],
        });
        this.nativeStarts.delete(key);
      } else
        this.gap(
          "missing-boundary",
          "Execution or tool end has no recorded start",
          { evidenceId: event.id },
        );
      if (type === "agent_settled") {
        agent.execution = "settled";
        agent.outcome = record.outcome ?? "unknown";
        event.outcome = agent.outcome;
        event.status = agent.outcome;
      }
    }
  }

  service(record, event) {
    const key = JSON.stringify([
      event.agentId,
      record.service,
      record.operation,
      event.operationId,
      record.attemptId,
    ]);
    if (record.phase === "started")
      this.serviceStarts.set(key, { event, input: record.input });
    if (record.phase !== "settled") return;
    const requestOutcome = record.meta?.requestOutcome ?? record.request_outcome;
    const failureSource = record.meta?.failureSource;
    const { attemptId, parentOperationId } = record;
    const attribution = { requestOutcome, failureSource, attemptId, parentOperationId };
    for (const [key, value] of Object.entries(attribution)) {
      if (typeof value !== "string") delete attribution[key];
    }
    Object.assign(event, attribution);
    event.status = record.error ? (requestOutcome === "unknown" ? "unknown" : "failed") : "settled";
    if (!record.error) this.serviceProofs.set(JSON.stringify([record.service, record.operation, event.operationId, event.agentId]), {
      event, objectId: record.output?.key ?? record.output?.id,
      version: typeof record.output?.text === "string" ? createHash("sha256").update(record.output.text).digest("hex") : record.output?.version,
    });
    const start = this.serviceStarts.get(key);
    event.toolName ??= searchName(start?.input?.tool);
    if (start) {
      const errDetail = record.error
        ? String(record.error.code ?? record.error.message ?? "error").slice(0, 120)
        : undefined;
      const rawTarget = start.input?.peer ?? start.input?.to ?? start.input?.agentId ?? start.input?.target ?? start.input?.recipient ?? record.output?.agentId;
      const target = typeof rawTarget === "string" && rawTarget.trim() ? rawTarget.trim().slice(0, 120) : undefined;
      this.spans.push({
        id: start.event.id,
        agentId: event.agentId,
        kind: "service",
        label: `${record.service}.${record.operation}`,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
        status: event.status,
        ...(target ? { target } : {}),
        ...(errDetail ? { detail: errDetail } : {}),
        ...attribution,
        evidenceIds: [start.event.id, event.id],
      });
      this.serviceStarts.delete(key);
    }
    if (record.service === "collaboration" && !record.error) {
      this.collaborationCalls.push({
        record,
        event,
        input: start?.input ?? record.input,
        startId: start?.event.id,
      });
    }
  }

  rebuildRelations() {
    const relations = [];
    for (const call of this.collaborationCalls) {
      const { record, event, input, startId } = call;
      if (
        !this.coreAgents.has(event.agentId) ||
        (record.caller?.runtimeId &&
          record.caller.runtimeId !== this.report.runtimeId)
      )
        continue;
      const output = record.output;
      if (record.operation === "spawn_agent") {
        const childId = output?.agentId ?? output?.botId;
        const admitted = this.inputs.get(`${childId}:${output?.requestId}`);
        const inputMatches = [...this.inputs.values()].find(
          (item) =>
            item.event.agentId === childId &&
            item.event.inputId === output?.inputId,
        );
        if (!this.coreAgents.has(childId) || (!inputMatches && !admitted))
          continue;
        const child = this.agent(childId);
        child.parentId = event.agentId;
        if (typeof output.task_name === "string")
          child.label = output.task_name;
        const spawnEv = [
          startId ? { id: startId, label: "Service start" } : null,
          { id: event.id, label: "Service settled" },
          { id: (inputMatches ?? admitted).event.id, label: "Child initial input" },
        ].filter(Boolean);
        relations.push({
          id: event.id,
          kind: "spawn",
          fromAgentId: event.agentId,
          toAgentId: childId,
          time: record.endedAt,
          evidenceIds: spawnEv.map((item) => item.id),
          evidenceLabels: spawnEv.map((item) => item.label),
          inputId: output.inputId,
        });
      }
      if (
        record.operation === "send_message" &&
        typeof output?.messageId === "string"
      ) {
        const sender = this.agent(event.agentId);
        const admission = [...this.inputs.values()].find(
          (item) =>
            item.event.requestId === output.messageId &&
            item.source === sender.label,
        );
        if (!admission || !this.coreAgents.has(admission.event.agentId))
          continue;
        const target = this.agent(admission.event.agentId);
        const canonicalTarget =
          typeof input?.target === "string" &&
          (input.target.startsWith("/")
            ? input.target
            : `${sender.label}/${input.target}`);
        if (input?.target !== target.id && canonicalTarget !== target.label)
          continue;
        const msgEv = [
          startId ? { id: startId, label: "Service start" } : null,
          { id: event.id, label: "Service settled" },
          { id: admission.event.id, label: "Recipient input admission" },
        ].filter(Boolean);
        relations.push({
          id: event.id,
          kind: "message",
          fromAgentId: sender.id,
          toAgentId: target.id,
          from: sender.label,
          time: record.endedAt,
          evidenceIds: msgEv.map((item) => item.id),
          evidenceLabels: msgEv.map((item) => item.label),
          messageId: output.messageId,
        });
      }
    }
    for (const { envelope, event } of this.envelopes) {
      if (envelope.kind !== "result" || !Number.isInteger(envelope.eventSeq))
        continue;
      const sender = [...this.agents.values()].find(
        (agent) =>
          agent.label === envelope.from && this.coreAgents.has(agent.id),
      );
      const admission = this.inputs.get(`${event.agentId}:${envelope.id}`);
      const origin =
        sender && this.agentEvents.get(`${sender.id}:${envelope.eventSeq}`);
      if (
        !sender ||
        !admission ||
        admission.source !== envelope.from ||
        !origin
      )
        continue;
      if (sender.parentId && sender.parentId !== event.agentId) continue;
      const outcome =
        origin.nativeEvent.type === "settled" &&
        origin.nativeEvent.outcome === "completed"
          ? "completed"
          : "failed";
      if (
        !["settled", "exit", "error"].includes(origin.nativeEvent.type) ||
        outcome !== envelope.outcome
      )
        continue;
      if (relations.some((relation) => relation.messageId === envelope.id))
        continue;
      relations.push({
        id: admission.event.id,
        kind: "result",
        fromAgentId: sender.id,
        toAgentId: event.agentId,
        from: envelope.from,
        eventSeq: envelope.eventSeq,
        outcome,
        messageId: envelope.id,
        time: admission.event.time,
        evidenceIds: [origin.event.id, admission.event.id, event.id],
        evidenceLabels: [
          "Child settled",
          "Core input admission",
          "Destination Session envelope",
        ],
      });
    }
    this.relations = relations;
  }

  async jsonl(path, kind, agentId) {
    let handle;
    try {
      handle = await safeOpen(this.path, path);
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    try {
      const stat = await handle.stat();
      let source = this.sources.get(path);
      if (!source) {
        source = {
          path,
          position: 0,
          line: 0,
          events: [],
          inode: stat.ino,
          device: stat.dev,
          lastSeq: 0,
        };
        this.sources.set(path, source);
      }
      if (
        source.position > stat.size ||
        source.inode !== stat.ino ||
        source.invalid
      ) {
        source.invalid = true;
        this.gap(
          "source-replaced",
          "A source file was truncated or replaced. Reopen the Viewer to rebuild its index",
          { path },
        );
        return;
      }
      let position = source.position;
      let pending = Buffer.alloc(0);
      while (position < stat.size) {
        const bytes = Buffer.alloc(Math.min(65536, stat.size - position));
        const { bytesRead } = await handle.read(
          bytes,
          0,
          bytes.length,
          position,
        );
        if (!bytesRead) break;
        this.bytesRead += bytesRead;
        position += bytesRead;
        pending = Buffer.concat([pending, bytes.subarray(0, bytesRead)]);
        let newline;
        while ((newline = pending.indexOf(10)) !== -1) {
          const length = newline + 1;
          const offset = source.position;
          source.position += length;
          source.line++;
          const line = pending.subarray(0, newline).toString("utf8");
          pending = pending.subarray(length);
          if (!line.trim()) continue;
          try {
            const record = JSON.parse(line);
            if (Number.isInteger(record.seq)) {
              if (record.seq !== source.lastSeq + 1)
                this.gap("sequence-gap", "Source record sequence has a gap", {
                  path,
                  expected: source.lastSeq + 1,
                  observed: record.seq,
                });
              source.lastSeq = record.seq;
            }
            const digest = createHash("sha256")
              .update(line + "\n")
              .digest("hex");
            this.add(
              record,
              {
                path,
                offset,
                length,
                line: source.line,
                inode: stat.ino,
                device: stat.dev,
                digest,
              },
              { ...(kind ? { kind } : {}), ...(agentId ? { agentId } : {}) },
            );
          } catch (error) {
            this.gap(
              "invalid-record",
              "A complete JSONL record could not be decoded",
              { path, line: source.line },
            );
          }
        }
        if (pending.length > maxLineBytes) {
          this.gap(
            "record-limit",
            "A JSONL record exceeds the 8 MiB read limit",
            { path, offset: source.position },
          );
          break;
        }
      }
    } finally {
      await handle.close();
    }
  }

  async models() {
    let entries;
    try {
      entries = await readdir(join(this.path, "model-trace"), {
        withFileTypes: true,
      });
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const name = `model-trace/${entry.name}/request.json`;
      let model = this.modelDirectories.get(entry.name);
      if (!model) {
        let data;
        try {
          data = await readBytes(this.path, name, 0, 65536);
        } catch (error) {
          if (missing(error)) continue;
          throw error;
        }
        const header = await completeModelHeader(this.path, name, data);
        if (!header) continue;
        const agentId = header.agentId ?? header.botId;
        if (header.runtimeId && header.runtimeId !== this.report.runtimeId) {
          this.gap(
            "runtime-mismatch",
            "Model record belongs to a different Runtime",
            { path: name },
          );
          continue;
        }
        const record = {
          type: "model",
          agentId,
          requestId: header.requestId,
          startedAt: header.startedAt,
        };
        const source = {
          path: name,
          offset: 0,
          length: data.total,
          inode: data.inode,
          device: data.device,
          modifiedAt: data.modifiedAt,
          identityDigest: createHash("sha256").update(data.text).digest("hex"),
        };
        this.sources.set(name, {
          path: name,
          position: data.total,
          events: [],
          inode: data.inode,
          device: data.device,
        });
        const event = this.add(record, source, {
          kind: "model",
          label: "Model request",
          status: "running",
          startedAt: record.startedAt,
          model: searchName(header.modelAlias ?? header.after?.model),
        });
        model = {
          event,
          directory: entry.name,
          modelName: header.modelAlias ?? header.after?.model,
        };
        this.modelDirectories.set(entry.name, model);
        this.files.set(name, {
          path: name,
          kind: "model",
          agentId,
          bytes: data.total,
        });
        for (const companion of ["response.txt", "result.json"]) {
          const path = `model-trace/${entry.name}/${companion}`;
          this.files.set(path, { path, kind: "model", agentId });
        }
      }
      if (!model.finished) {
        let result;
        try {
          result = await readJSON(
            this.path,
            `model-trace/${entry.name}/result.json`,
          );
        } catch (error) {
          if (error instanceof SyntaxError) continue;
          throw error;
        }
        if (result) {
          const status = result.state ?? result.terminalStatus ?? "unknown";
          const resultPath = `model-trace/${entry.name}/result.json`;
          const resultSource = await readBytes(this.path, resultPath, 0, 1);
          const size = resultSource.total;
          this.sources.set(resultPath, {
            path: resultPath,
            position: size,
            events: [],
          });
          const resultEvent = this.add(
            {
              ...result,
              type: "model",
              agentId: model.event.agentId,
              requestId: model.event.requestId,
              at: result.endedAt,
            },
            {
              path: resultPath,
              offset: 0,
              length: size,
              inode: resultSource.inode,
              device: resultSource.device,
              modifiedAt: resultSource.modifiedAt,
              identityDigest: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
            },
            {
              kind: "model",
              label: "Model result",
              status,
              model: model.event.model,
            },
          );
          // A foreign result neither completes the request nor consumes its future result bytes.
          if (!resultEvent) {
            this.sources.delete(resultPath);
            continue;
          }
          model.finished = true;
          model.event.endedAt = result.endedAt;
          model.event.status = status;
          const inTok = result.usage?.inputTokens ?? result.usage?.input_tokens;
          const outTok = result.usage?.outputTokens ?? result.usage?.output_tokens;
          const usage =
            Number.isFinite(inTok) || Number.isFinite(outTok)
              ? { inputTokens: inTok ?? 0, outputTokens: outTok ?? 0 }
              : undefined;
          this.spans.push({
            id: model.event.id,
            agentId: model.event.agentId,
            kind: "model",
            label: "Model request",
            startedAt: model.event.startedAt,
            endedAt: result.endedAt,
            status: model.event.status,
            ...(model.modelName ? { model: model.modelName } : {}),
            ...(usage ? { usage } : {}),
            evidenceIds: [model.event.id, resultEvent.id],
          });
        }
      }
    }
  }

  update() {
    this.updateQueue = this.updateQueue
      .catch(() => {})
      .then(() => this.refresh());
    return this.updateQueue;
  }

  async refresh() {
    const report = await readJSON(this.path, "runtime.json");
    if (!report) throw failure("Run runtime.json is missing", 404);
    this.report = report;
    this.project = this.projectAllowed === false ? undefined :
      await readProjectOutcome(this.root, this.path, report.runtimeId);
    const schema = report.config?.schemaVersion ?? report.schemaVersion ?? 1;
    if (schema !== 1)
      this.gap(
        "unsupported-version",
        `Runtime record schema ${schema} has no decoder`,
      );
    for (const saved of report.agents ?? report.bots ?? []) {
      const agent = this.agent(saved.agentId ?? saved.botId ?? saved.id);
      if (agent) this.coreAgents.add(agent.id);
      if (agent)
        Object.assign(agent, {
          execution: saved.execution ?? agent.execution,
          cleanup: saved.cleanup ?? agent.cleanup,
          ...(saved.profile ? { profile: saved.profile } : {}),
        });
    }
    await this.jsonl("evidence.jsonl");
    await this.jsonl("research-events.jsonl", "research");
    const names = await readdir(this.path);
    for (const name of names.filter(name => /^service-calls(?:-recovery-\d+)?\.jsonl$/.test(name)).sort()) {
      await this.jsonl(name, "service");
    }
    await this.jsonl("service-states.jsonl", "service-state");
    await this.observations(names);
    await this.models();
    const harnessReport = await readJSON(this.path, "harness-report.json");
    const environmentReport = await readJSON(
      this.path,
      "environment-report.json",
    );
    const handoffReport = await readJSON(this.path, "handoff-report.json");
    this.harness = harnessReport ?? environmentReport ?? handoffReport;
    this.harnessReportPath = harnessReport ? "harness-report.json" :
      environmentReport ? "environment-report.json" : handoffReport ? "handoff-report.json" : undefined;
    if (this.harness?.runtimeId && this.harness.runtimeId !== report.runtimeId) {
      this.gap("report-identity", "Harness report belongs to another Runtime");
      this.harness = undefined;
      this.harnessReportPath = undefined;
    }
    if (handoffReport) this.files.set("handoff-report.json", { path: "handoff-report.json", kind: "report" });
    if (harnessReport)
      this.files.set("harness-report.json", {
        path: "harness-report.json",
        kind: "report",
      });
    if (environmentReport)
      this.files.set("environment-report.json", {
        path: "environment-report.json",
        kind: "report",
      });
    for (const member of Array.isArray(this.harness?.collaboration?.members) ? this.harness.collaboration.members : []) {
      if (!member) continue;
      const agent = this.agent(member.agentId ?? member.botId);
      if (agent) agent.label = member.path ?? agent.label;
    }
    for (const [index, peer] of (this.harness?.peers ?? []).entries()) {
      const agent = this.agent(peer.agentId ?? peer.botId);
      if (agent && agent.label === agent.id) {
        agent.label = `peer-${index} (${agent.id.slice(0, 6)})`;
        if (!agent.profile) agent.profile = "peer";
      }
    }
    for (const [path, file] of this.files) {
      if (file.kind === "artifact" || file.kind === "session") this.files.delete(path);
    }
    for (const file of this.researchCandidates.values()) this.files.set(file.path, { ...file });
    for (const agent of this.agents.values()) {
      for (const kind of ["session", "artifacts"]) {
        const manifestPath = `${agent.id}/${kind}/manifest.json`;
        const manifest = await readJSON(this.path, manifestPath);
        if (!manifest) continue;
        this.files.set(manifestPath, {
          path: manifestPath,
          kind: kind === "session" ? "session" : "artifact",
          agentId: agent.id,
        });
        for (const file of manifest.files ?? []) {
          if (
            typeof file.path !== "string" ||
            isAbsolute(file.path) ||
            file.path
              .split(/[\\/]/)
              .some((part) => part === "." || part === "..")
          ) {
            this.gap(
              "invalid-path",
              "Manifest file path escapes its artifact namespace",
              { path: manifestPath },
            );
            continue;
          }
          const path = `${agent.id}/${kind}/files/${file.path}`;
          this.files.set(path, {
            path,
            kind: kind === "session" ? "session" : "artifact",
            agentId: agent.id,
            bytes: file.bytes,
            sha256: file.sha256,
          });
          if (kind === "session" && path.endsWith(".jsonl"))
            await this.jsonl(path, "session", agent.id);
        }
      }
    }
    for (const saved of report.agents ?? report.bots ?? []) {
      const agent = this.agent(saved.agentId ?? saved.botId ?? saved.id);
      if (agent && saved.execution === "stopped")
        agent.execution = saved.execution;
    }
    this.rebuildRelations();
    this.explicitCollaboration();
    this.files.set("runtime.json", { path: "runtime.json", kind: "report" });
    for (const file of this.files.values()) {
      if (file.kind !== "artifact") continue;
      try { const handle = await safeOpen(this.path, file.path); await handle.close(); file.availability = "available"; }
      catch (error) { if (missing(error)) file.availability = "missing"; else if (error.status) file.availability = "unavailable"; else throw error; }
    }
    for (const path of this.fileVersionChecks.keys()) {
      if (!this.files.has(path)) this.fileVersionChecks.delete(path);
    }
    await this.explicitRelations();
  }

  positions() {
    return Object.fromEntries(
      [...this.sources].map(([path, source]) => [path, source.position]),
    );
  }

  activityEntries() {
    const openSpans = [...this.nativeStarts.values()].map((event) => ({
      id: event.id,
      agentId: event.agentId,
      kind: event.kind,
      label: event.toolName ?? event.label,
      startedAt: event.time,
      status: "open",
      evidenceIds: [event.id],
    }));
    for (const { event } of this.serviceStarts.values()) {
      openSpans.push({
        id: event.id,
        agentId: event.agentId,
        kind: "service",
        label: `${event.service}.${event.operation}`,
        startedAt: event.time,
        status: "open",
        evidenceIds: [event.id],
      });
    }
    for (const model of this.modelDirectories.values()) {
      if (!model.finished) openSpans.push({
        id: model.event.id,
        agentId: model.event.agentId,
        kind: "model",
        label: "Model request",
        model: model.modelName,
        startedAt: model.event.startedAt,
        status: "open",
        evidenceIds: [model.event.id],
      });
    }
    return [
      ...this.spans,
      ...openSpans,
      ...this.inputObservations,
      ...this.researchPoints,
      ...(!this.hasNative ? this.sessionToolResults : []),
    ];
  }

  buildServiceFlow() {
    const byLabel = new Map();
    for (const ag of this.agents.values()) {
      byLabel.set(ag.id, ag.id);
      if (ag.label) {
        byLabel.set(ag.label, ag.id);
        byLabel.set(ag.label.toLowerCase(), ag.id);
        const tail = ag.label.split("/").filter(Boolean).at(-1);
        if (tail) byLabel.set(tail.toLowerCase(), ag.id);
      }
    }
    const resolveTargetAgent = (raw) => {
      if (typeof raw !== "string" || !raw) return null;
      return byLabel.get(raw) ?? byLabel.get(raw.toLowerCase()) ?? null;
    };
    const isErr = (s) => typeof s === "string" && /fail|error|unknown|reject|interrupt|abort|timeout/i.test(s);
    const inMap = new Map();
    const outMap = new Map();
    let totalCalls = 0;

    const addEdge = (from, service, to, toKind, err) => {
      totalCalls++;
      const inKey = `${from}\0${service}`;
      const inRow = inMap.get(inKey) ?? { from, service, count: 0, errors: 0 };
      inRow.count++;
      if (err) inRow.errors++;
      inMap.set(inKey, inRow);

      const outKey = `${service}\0${to}`;
      const outRow = outMap.get(outKey) ?? { service, to, toKind, count: 0, errors: 0 };
      outRow.count++;
      if (err) outRow.errors++;
      outMap.set(outKey, outRow);
    };

    const relationTargets = new Map();
    for (const rel of this.relations) {
      for (const eid of rel.evidenceIds ?? []) {
        if (rel.toAgentId) relationTargets.set(eid, rel.toAgentId);
      }
    }

    const handledRelationIds = new Set();
    for (const sp of this.spans) {
      if (sp.kind !== "service" || !sp.agentId) continue;
      const service = sp.label || "service";
      let targetAgent = resolveTargetAgent(sp.target);
      if (!targetAgent) {
        for (const eid of sp.evidenceIds ?? []) {
          if (relationTargets.has(eid)) {
            targetAgent = relationTargets.get(eid);
            handledRelationIds.add(eid);
            break;
          }
        }
      }
      const svcRoot = service.split(".")[0] || service;
      const to = targetAgent ?? `endpoint:${svcRoot}`;
      const toKind = targetAgent ? "agent" : "endpoint";
      addEdge(sp.agentId, service, to, toKind, isErr(sp.status));
    }

    for (const rel of this.relations) {
      if (!rel.fromAgentId || !rel.toAgentId) continue;
      if ((rel.evidenceIds ?? []).some(eid => handledRelationIds.has(eid))) continue;
      const service = `collaboration.${rel.kind || "handoff"}`;
      addEdge(rel.fromAgentId, service, rel.toAgentId, "agent", false);
    }

    return {
      totalCalls,
      inbound: [...inMap.values()].sort((a, b) => b.count - a.count),
      outbound: [...outMap.values()].sort((a, b) => b.count - a.count),
    };
  }

  timelineEntries() {
    // Undated observations still count as activity, but cannot be placed on a clock.
    return this.activityEntries().filter((item) =>
      !Object.hasOwn(item, "time") || Number.isFinite(timestamp(item.time)));
  }

  buildTimelineProfile(entries, { from, to, bucketCount = 120, endOfOpen } = {}) {
    if (!entries.length) return null;
    const getStart = (item) => timelineStart(item);
    const getEnd = (item) => Object.hasOwn(item, "time") ? getStart(item) : (timestamp(item.endedAt) || endOfOpen || getStart(item));
    const minT = from !== undefined ? from : Math.min(...entries.map(getStart));
    const maxT = to !== undefined ? to : Math.max(...entries.map(getEnd));
    const span = Math.max(1, maxT - minT);
    const count = Math.max(24, Math.min(240, bucketCount));
    const bucketMs = span / count;

    // Semantic deduplication: hide tool wrappers around service calls, and service calls promoted to research events.
    const byAgent = new Map();
    for (const item of entries) {
      if (!byAgent.has(item.agentId)) byAgent.set(item.agentId, { service: [], research: [] });
      if (item.kind === "service") byAgent.get(item.agentId).service.push([getStart(item), getEnd(item)]);
      else if (item.kind === "research") byAgent.get(item.agentId).research.push(getStart(item));
    }
    const isHiddenWrapper = (item) => {
      if (item.kind !== "tool" && item.kind !== "service") return false;
      const g = byAgent.get(item.agentId);
      if (!g) return false;
      const s = getStart(item), e = getEnd(item);
      if (item.kind === "tool") {
        return g.service.some(([ss, se]) => ss >= s - 250 && se <= e + 250);
      }
      return g.research.some((rt) => rt >= s - 250 && rt <= e + 250);
    };

    const isErr = (s) => typeof s === "string" && /fail|error|unknown|reject|interrupt|abort|timeout/i.test(s);
    const isMilestone = (item) =>
      isErr(item.status) ||
      (item.kind === "research" && /^(?:team\.ready|candidate\.|train\.|final\.|run\.cleanup)/.test(item.operation ?? item.label ?? ""));

    // Accumulate sparse buckets per agent -> kind -> bucketIdx
    const grid = new Map();
    const landmarks = [];
    for (const item of entries) {
      if (item.kind === "execution") continue;
      if (isHiddenWrapper(item)) continue;
      const s = getStart(item), e = Math.max(s, getEnd(item));
      if (e < minT || s > maxT) continue;
      const bStart = Math.max(0, Math.min(count - 1, Math.floor((s - minT) / bucketMs)));
      const bEnd = Math.max(bStart, Math.min(count - 1, Math.floor((e - minT) / bucketMs)));
      if (!grid.has(item.agentId)) grid.set(item.agentId, new Map());
      const agMap = grid.get(item.agentId);
      if (!agMap.has(item.kind)) agMap.set(item.kind, new Map());
      const kMap = agMap.get(item.kind);
      const err = isErr(item.status) ? 1 : 0;
      const tokens = Number(item.usage?.inputTokens || 0) + Number(item.usage?.outputTokens || 0);
      for (let b = bStart; b <= bEnd; b++) {
        const bLo = minT + b * bucketMs;
        const bHi = bLo + bucketMs;
        const overlap = Object.hasOwn(item, "time") ? 0 : Math.max(0, Math.min(e, bHi) - Math.max(s, bLo));
        let cell = kMap.get(b);
        if (!cell) {
          cell = [b, 0, 0, 0, 0];
          kMap.set(b, cell);
        }
        if (b === bStart) {
          cell[1] += 1;
          cell[3] += err;
          cell[4] += tokens;
        }
        cell[2] += Math.round(overlap);
      }
      if (isMilestone(item) && landmarks.length < 250) {
        landmarks.push(item);
      }
    }

    const series = {};
    for (const [agentId, agMap] of grid) {
      series[agentId] = {};
      for (const [kind, kMap] of agMap) {
        series[agentId][kind] = [...kMap.values()].sort((a, b) => a[0] - b[0]);
      }
    }
    return {
      from: minT,
      to: maxT,
      bucketCount: count,
      bucketMs: Math.round(bucketMs),
      totalEntries: entries.length,
      series,
      landmarks,
    };
  }

  timeline({ from, to, agentId, memberId, focus } = {}) {
    const entries = this.timelineEntries();
    let focusedEntry;
    let focusedEvent;
    if (focus !== undefined) {
      focusedEvent = this.byId.get(focus);
      if (!focusedEvent) throw failure("Record was not found", 404);
      focusedEntry = entries.find((item) => item.evidenceIds?.includes(focus));
      // A raw observation without a paired interval stays a timestamped point.
      if (!focusedEntry && Number.isFinite(timestamp(focusedEvent.time))) {
        focusedEntry = {
          id: focusedEvent.id, agentId: focusedEvent.agentId,
          kind: focusedEvent.kind, label: focusedEvent.label,
          time: focusedEvent.time, status: focusedEvent.status,
          evidenceIds: [focusedEvent.id],
        };
        entries.push(focusedEntry);
      }
      if (focusedEntry && Number.isFinite(timelineStart(focusedEntry)) && from === undefined && to === undefined) {
        from = timelineStart(focusedEntry) - 10000;
        to = (timestamp(focusedEntry.endedAt) || timelineStart(focusedEntry)) + 20000;
      }
    }
    for (const [name, value] of [["from", from], ["to", to]]) {
      if (value !== undefined && (!Number.isSafeInteger(value) || Math.abs(value) > 8.64e15)) {
        throw failure(`Invalid timeline ${name}`);
      }
    }
    if (from !== undefined && to !== undefined && from > to) {
      throw failure("Timeline from must not exceed to");
    }
    const endOfOpen = timestamp(this.endedAt);
    const matches = entries.filter((item) => {
      const start = timelineStart(item);
      const end = Object.hasOwn(item, "time") ? start : timestamp(item.endedAt) || endOfOpen || start;
      return (!agentId || item.agentId === agentId) && (!memberId || this.agents.get(item.agentId)?.memberId === memberId) &&
        (from === undefined || end >= from) && (to === undefined || start <= to);
    }).sort(compareTimeline);
    const truncated = matches.length > timelineLimit;
    const selected = matches.slice(-timelineLimit);
    // A searched boundary is always visible, even in a window with >1,000 entries.
    if (focusedEntry && matches.includes(focusedEntry) && !selected.includes(focusedEntry)) {
      selected[0] = focusedEntry;
      selected.sort(compareTimeline);
    }
    const profile = truncated
      ? this.buildTimelineProfile(matches, { from, to, bucketCount: 140, endOfOpen })
      : null;
    return {
      spans: selected.filter((item) => !Object.hasOwn(item, "time")),
      points: selected.filter((item) => Object.hasOwn(item, "time")),
      total: matches.length,
      truncated,
      limit: timelineLimit,
      ...(profile ? { profile } : {}),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(focusedEvent ? { focus: {
        recordId: focusedEvent.id,
        agentId: focusedEvent.agentId,
        time: Number.isFinite(timestamp(focusedEvent.time)) ? timestamp(focusedEvent.time) : null,
      } } : {}),
    };
  }

  eventFilter({ agentId, type, query = "" } = {}) {
    if (typeof query !== "string" || query.length > searchFieldLimit) {
      throw failure(`query must contain at most ${searchFieldLimit} characters`);
    }
    const needle = query.trim().toLowerCase();
    return (event) => {
      if (agentId && event.agentId !== agentId) return false;
      if (type && (type === "lifecycle"
        ? !lifecycleKinds.has(event.kind) && !lifecycleKinds.has(event.type)
        : event.kind !== type && event.type !== type)) return false;
      if (!needle) return true;
      const agent = this.agents.get(event.agentId);
      // Only bounded names and identities enter search; prompt/SSE bodies stay on disk.
      return [event.label, event.kind, event.type, event.agentId, agent?.label,
        agent?.profile, event.requestId, event.inputId, event.operationId,
        event.service && `${event.service}.${event.operation ?? ""}`,
        event.toolName, event.model, event.candidate, event.sha256, event.basedOn, event.basedOnSha256]
        .map((value) => searchName(value) ?? "").join(" ").toLowerCase().includes(needle);
    };
  }

  explicitCollaboration() {
    this.members = [];
    for (const agent of this.agents.values()) delete agent.memberId;
    const collaboration = this.harness?.collaboration ?? this.project?.collaboration;
    if (collaboration?.schemaVersion !== 1 || collaboration.runtimeId !== this.report.runtimeId ||
        this.harness?.runtimeId && this.harness.runtimeId !== this.report.runtimeId) return;
    const ids = new Set();
    const assigned = new Set();
    for (const member of (Array.isArray(collaboration.members) ? collaboration.members : []).slice(0, 10000)) {
      if (!member || typeof member.id !== "string" || !member.id || ids.has(member.id) || !Array.isArray(member.instances)) {
        this.gap("member-identity", "Harness member identity or instances are invalid");
        continue;
      }
      ids.add(member.id);
      const instances = [];
      for (const instance of member.instances.slice(0, 10000)) {
        if (!instance || instance.runtimeId !== this.report.runtimeId || !this.agents.has(instance.agentId) || assigned.has(instance.agentId)) {
          this.gap("member-instance", "Harness instance identity is missing, outside this Runtime or assigned twice");
          continue;
        }
        assigned.add(instance.agentId);
        const agent = this.agents.get(instance.agentId);
        agent.memberId = member.id;
        instances.push({ agentId: instance.agentId, runtimeId: instance.runtimeId,
          createdAt: instance.createdAt, replacedAt: instance.replacedAt,
          reason: typeof instance.reason === "string" ? instance.reason.slice(0, 1000) : undefined,
          evidenceRefs: Array.isArray(instance.evidenceRefs) ? instance.evidenceRefs.slice(0, 100) : [],
          evidenceIds: (Array.isArray(instance.evidenceRefs) ? instance.evidenceRefs : []).slice(0, 100)
            .flatMap(reference => reference ? this.instanceEvidence.get(JSON.stringify([instance.agentId, reference.type, reference.requestId])) ?? [] : []).slice(0, 100) });
      }
      if (instances.length) this.members.push({ id: member.id, label: String(member.label ?? member.id).slice(0, 256), instances });
    }
  }

  async archivedFileStatus(file, digest) {
    try {
      const handle = await safeOpen(this.path, file.path);
      try {
        const stat = await handle.stat({ bigint: true });
        const signature = `${digest}:${file.bytes}:${fileStatSignature(stat)}`;
        const cached = this.fileVersionChecks.get(file.path);
        if (cached?.signature === signature) return cached.status;
        const result = await readVerifiedFile(handle, stat, digest, file.bytes);
        const status = result ? "verified" : "version-changed";
        this.fileVersionChecks.set(file.path, { signature, status });
        return status;
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (missing(error)) return "missing";
      if (error.status || ["EACCES", "EPERM", "ELOOP"].includes(error.code)) return "unavailable";
      throw error;
    }
  }

  async explicitRelations() {
    const collaboration = this.harness?.collaboration ?? this.project?.collaboration;
    if (collaboration?.schemaVersion !== 1 || collaboration.runtimeId !== this.report.runtimeId ||
        this.harness?.runtimeId && this.harness.runtimeId !== this.report.runtimeId) return;
    for (const relation of (Array.isArray(collaboration.relations) ? collaboration.relations : []).slice(0, 10000)) {
      if (!relation || typeof relation.id !== "string" || !["published", "read", "handoff", "adopted", "business-accepted"].includes(relation.kind)) {
        this.gap("relation-identity", "Harness relation has an invalid identity or fact kind");
        continue;
      }
      const from = this.members.find(member => member.id === relation.fromMemberId);
      const to = this.members.find(member => member.id === relation.toMemberId);
      if (!from || !to || typeof relation.object?.id !== "string" || typeof relation.object?.version !== "string") {
        this.gap("relation-reference", "Harness relation participants or object version are unavailable");
        continue;
      }
      const evidenceIds = [];
      const evidencedInstances = new Set();
      const files = [];
      const fileEvidence = [];
      const gaps = [];
      for (const reference of (Array.isArray(relation.evidenceRefs) ? relation.evidenceRefs : []).slice(0, 100)) {
        if (!reference || typeof reference !== "object") { gaps.push("Invalid evidence reference"); continue; }
        if (reference.path) {
          const file = this.files.get(reference.path);
          const sha256 = recordedSha256(reference.sha256);
          const matchesManifest = file && sha256 && recordedSha256(file.sha256) === sha256;
          const status = matchesManifest ? await this.archivedFileStatus(file, sha256) : "record-mismatch";
          fileEvidence.push({ path: reference.path, sha256, status,
            ...(status === "verified" ? { identity: `sha256:${sha256}` } : {}) });
          if (matchesManifest && file.kind === "artifact") {
            file.availability = status === "verified" ? "available" : status;
          }
          if (status === "verified") files.push(reference.path);
          else gaps.push(`${fileEvidenceGaps[status]}: ${reference.path}`);
        } else {
          const proof = this.serviceProofs.get(JSON.stringify([reference.serviceId, reference.operation, reference.operationId, reference.agentId]));
          if (proof && proof.objectId === relation.object.id && proof.version === relation.object.version &&
              [...from.instances, ...to.instances].some(instance => instance.agentId === reference.agentId)) {
            evidenceIds.push(proof.event.id);
            evidencedInstances.add(reference.agentId);
          } else gaps.push("Service reference, object version or participant does not match recorded evidence");
        }
      }
      this.relations.push({ ...relation, id: `harness:${relation.id}:${createHash("sha256").update(JSON.stringify(relation)).digest("hex").slice(0, 24)}`, explicit: true,
        fromAgentId: from.instances.find(instance => evidencedInstances.has(instance.agentId))?.agentId,
        toAgentId: to.instances.find(instance => evidencedInstances.has(instance.agentId))?.agentId,
        evidenceIds, files, fileEvidence, gaps, evidenceLabels: evidenceIds.map(() => "Recorded Service result") });
    }
  }

  async observations(names) {
    for (const [path, file] of this.files) if (file.kind === "service-state") this.files.delete(path);
    const indexed = [...this.stateExports.values()];
    for (const path of names.filter(name => /^service-state\.[a-zA-Z0-9_-]+\.json$/.test(name))) {
      if (!indexed.some(entry => entry.path === path)) indexed.push({ path, status: "exported" });
    }
    this.serviceStates = [];
    for (const entry of indexed) {
      let snapshot = { ...entry };
      if (entry.path) {
        // Recorded paths use the same bounded, symlink-free read boundary as all evidence.
        try {
          if (typeof entry.path !== "string" || !/^service-state\.[a-zA-Z0-9_.-]+\.json$/.test(entry.path)) throw failure("Invalid Service state file reference");
          const state = await readJSON(this.path, entry.path);
          if (!state) snapshot.status = "missing";
          else if (state.serviceId && (!entry.serviceId || state.serviceId === entry.serviceId) &&
              (!entry.instanceId || entry.instanceId === state.instanceId)) {
            snapshot = { ...state, ...entry, status: state.truncated ? "truncated" : entry.status,
              metadata: state.metadata, state: state.state };
            this.files.set(entry.path, { path: entry.path, kind: "service-state", serviceId: snapshot.serviceId });
          } else snapshot.status = "invalid";
        } catch (error) {
          snapshot.status = missing(error) ? "missing" : "unavailable";
        }
      }
      this.serviceStates.push(snapshot);
    }
  }

  summary() {
    const report = this.report;
    const gaps = [...this.gaps];
    if (!this.hasNative)
      gaps.push({
        kind: "missing-boundary",
        message:
          "Native execution boundaries unavailable in this record version",
      });
    if (report.evidence?.lost)
      gaps.push({
        kind: "trace-gap",
        message: `${report.evidence.lost} lifecycle records were lost`,
      });
    if (report.modelTrace?.lost)
      gaps.push({
        kind: "trace-gap",
        message: `${report.modelTrace.lost} model records were lost`,
      });
    if (report.evidence?.pending)
      gaps.push({
        kind: "pending",
        message: `${report.evidence.pending} lifecycle records await persistence`,
      });
    const activityCounts = { model: 0, service: 0, tool: 0, input: 0 };
    const agentTools = new Map();
    const agentServices = new Map();
    const agentModels = new Map();
    for (const item of this.activityEntries()) {
      if (Object.hasOwn(activityCounts, item.kind)) activityCounts[item.kind]++;
      if (!item.agentId) continue;
      if (item.kind === "tool" && item.label) {
        if (!agentTools.has(item.agentId)) agentTools.set(item.agentId, new Set());
        agentTools.get(item.agentId).add(item.label);
      } else if (item.kind === "service" && item.label) {
        if (!agentServices.has(item.agentId)) agentServices.set(item.agentId, new Set());
        agentServices.get(item.agentId).add(item.label);
      } else if (item.kind === "model" && item.model) {
        agentModels.set(item.agentId, item.model);
      }
    }
    const serviceFlow = this.buildServiceFlow();
    const timeline = this.timeline();
    const timelineProfile = timeline.profile ?? this.buildTimelineProfile(this.timelineEntries(), {
      from: Number.isFinite(timestamp(this.startedAt)) ? timestamp(this.startedAt) : undefined,
      to: Number.isFinite(timestamp(this.endedAt)) ? timestamp(this.endedAt) : undefined,
      bucketCount: 140,
      endOfOpen: timestamp(this.endedAt),
    });
    const attention = [...this.byId.values()].filter(needsAttention);
    const harnessName = this.project?.harness ?? this.harness?.harness ?? (
      this.harnessReportPath === "handoff-report.json" ? "Messages" :
        this.harness?.collaboration && this.harness.collaboration.schemaVersion !== 1 ? "Subagents" :
          this.harness?.peers ? "Substrate" : undefined);
    return {
      id: this.id,
      runtimeId: report.runtimeId,
      label: report.name ?? report.runtimeId ?? this.id,
      ...(harnessName ? { harness: harnessName } : {}),
      status: report.status ?? "unknown",
      startedAt: this.startedAt,
      endedAt: report.status === "closed" ? this.endedAt : undefined,
      latestAt: this.endedAt,
      agents: [...this.agents.values()].map(agent => ({ ...agent,
        ...(agentModels.get(agent.id) ? { model: agentModels.get(agent.id) } : {}),
        observedTools: [...(agentTools.get(agent.id) ?? [])].sort(),
        observedServices: [...(agentServices.get(agent.id) ?? [])].sort(),
        profileDefinition: this.profileDefinitions.get(agent.profile) ?? report.config?.profiles?.[agent.profile],
        configurationRecords: configurationSummary(this.configurationRecords.get(agent.id)),
        configurationRecordTotal: this.configurationRecords.get(agent.id)?.length ?? 0 })),
      serviceFlow,
      members: this.members,
      configuration: report.config,
      serviceStates: this.serviceStates.map(({ state, ...metadata }) => metadata),
      ...(localWorkerSummary(report.localWorker) ? { localWorker: localWorkerSummary(report.localWorker) } : {}),
      verification: this.project?.verification ?? this.harness?.artifactVerification ?? { status: "not-recorded" },
      attentionTotal: attention.length,
      attention: attention.slice(0, 100).map(event => ({ id: event.id, agentId: event.agentId, label: event.label, status: event.status, time: event.time, requestId: event.requestId, operationId: event.operationId })),
      ...(Array.isArray(report.pending) || Array.isArray(report.agents ?? report.bots) ? {
        pendingResources: {
          ...(Array.isArray(report.pending) ? { pending: report.pending } : {}),
          ...(Array.isArray(report.agents ?? report.bots) ? {
            agents: (report.agents ?? report.bots)
              .filter(agent => agent.cleanup !== "complete")
              .map(agent => ({ ...agent, cleanup: agent.cleanup ?? "unknown" })),
          } : {}),
        },
      } : {}),
      export: this.project?.export ?? { status: "not-recorded" },
      relations: this.relations,
      gaps,
      files: [...this.files.values()],
      hasNative: this.hasNative,
      activityCounts,
      spansTruncated: timeline.truncated,
      timelineTotal: timeline.total,
      ...(timelineProfile ? { timelineProfile } : {}),
      spans: timeline.spans,
      points: timeline.points,
      outcome: this.project?.outcome ?? (this.harness?.business?.status ? { status: this.harness.business.status, report: this.harnessReportPath } : this.harness
        ? {
            status: this.harness.businessFailure
              ? "failed"
              : this.harness.result !== undefined
                ? "recorded"
                : "unknown",
            businessFailure: this.harness.businessFailure
              ? String(
                  this.harness.businessFailure.message ??
                    this.harness.businessFailure,
                ).slice(0, 1000)
              : null,
            report: this.harnessReportPath,
          }
        : { status: "unknown" }),
      cleanup: report.cleanup ?? "unknown",
      cursor: encodeCursor(this.positions()),
      total: this.total,
      format: {
        readerVersion: version,
        schemaVersion:
          report.config?.schemaVersion ?? report.schemaVersion ?? 1,
        vocabulary: report.bots ? "bot-v1" : "agent-v1",
        coreVersion: report.config?.coreVersion,
      },
      index: { bytesRead: this.bytesRead, sourceCount: this.sources.size },
    };
  }
}

export async function createTraceReader({ root }) {
  const requestedRoot = resolve(root);
  let rootPath = requestedRoot;
  let rootStatus = "missing";
  const runs = new Map();
  const reports = new Map();
  const reportDirectories = new Map();
  const indexes = new Map();
  let discovery;
  async function scan() {
    try {
      const canonical = await realpath(requestedRoot);
      if (!(await lstat(canonical)).isDirectory()) throw failure("Trace root must be a directory");
      if (canonical !== rootPath) indexes.clear();
      rootPath = canonical;
      rootStatus = "ready";
    } catch (error) {
      if (error.code === "ENOENT") {
        rootPath = requestedRoot;
        rootStatus = "missing";
        runs.clear(); reports.clear(); reportDirectories.clear(); indexes.clear();
        return;
      }
      if (["EACCES", "EPERM"].includes(error.code)) throw failure("Cannot read the Trace root: " + requestedRoot, 403);
      throw error;
    }
    const found = new Map();
    const foundReports = new Map();
    async function visit(path, depth) {
      if (depth > 5 || found.size + foundReports.size >= 10000) return;
      let entries;
      try {
        entries = await readdir(path, { withFileTypes: true });
      } catch (error) {
        if (path === rootPath) {
          if (missing(error)) { rootStatus = "missing"; return; }
          if (["EACCES", "EPERM"].includes(error.code)) throw failure("Cannot read the Trace root: " + rootPath, 403);
        }
        if (missing(error) || ["EACCES", "EPERM"].includes(error.code)) return;
        throw error;
      }
      if (entries.some(entry => entry.name === "project-run.json" && entry.isFile())) {
        try {
          const report = await readJSON(rootPath, relative(rootPath, join(path, "project-run.json")));
          if (validProjectReport(report, path)) {
            // Runtime IDs remain relative paths. A leading slash makes this new
            // report namespace unambiguous even when names overlap below a root.
            const location = relative(rootPath, path).split(sep).join("/");
            const id = location ? "/harness/" + location : "/harness";
            foundReports.set(id, { id, path, report });
          }
        } catch (error) {
          if (!(error instanceof SyntaxError) && !error.status && !["EACCES", "EPERM"].includes(error.code)) throw error;
        }
      }
      if (
        found.size + foundReports.size < 10000 &&
        entries.some((entry) => entry.name === "runtime.json" && entry.isFile())
      ) {
        found.set(
          relative(rootPath, path).split(sep).join("/") || basename(rootPath),
          path,
        );
        return;
      }
      for (const entry of entries) {
        if (
          entry.isDirectory() &&
          !entry.name.startsWith(".") &&
          !["node_modules", "model-trace", "session", "artifacts"].includes(
            entry.name,
          )
        )
          await visit(join(path, entry.name), depth + 1);
      }
    }
    await visit(rootPath, 0);
    const runtimeIds = new Map();
    for (const [id, path] of found) {
      try {
        const runtimeId = (await readJSON(path, "runtime.json"))?.runtimeId;
        if (typeof runtimeId === "string") {
          if (!runtimeIds.has(runtimeId)) runtimeIds.set(runtimeId, []);
          runtimeIds.get(runtimeId).push({ id, runtimeId, path });
        }
      } catch {
        // Runtime list entries retain their own unreadable status below.
      }
    }
    for (const entry of foundReports.values()) {
      const runtimeId = projectRuntimeId(entry.report);
      const matches = runtimeIds.get(runtimeId);
      if (matches?.length === 1 && dirname(matches[0].path) === entry.path) {
        const { id, runtimeId } = matches[0];
        entry.linkedRuntime = { id, runtimeId };
      } else if (!runtimeId) {
        const hasIdentity = entry.report.result?.runtimeId !== undefined || entry.report.cleanup?.receipt?.runtimeId !== undefined;
        entry.runtimeGap = hasIdentity
          ? "The Harness report contains invalid or conflicting Runtime identities"
          : "No Runtime identity was recorded in this Harness report";
      } else if (matches?.length > 1) {
        entry.runtimeGap = "Multiple Runtime records share the identity recorded in this Harness report";
      } else if (matches?.length === 1) {
        entry.runtimeGap = "The matching Runtime is not recorded directly under this Harness Run";
      } else {
        entry.runtimeGap = "No Runtime record found for the identity recorded in this Harness report";
      }
    }
    runs.clear();
    for (const [id, path] of found) runs.set(id, path);
    reports.clear(); reportDirectories.clear();
    for (const [id, entry] of foundReports) {
      reports.set(id, entry);
      reportDirectories.set(entry.path, entry);
    }
  }
  function discover() {
    if (!discovery) discovery = scan().finally(() => { discovery = undefined; });
    return discovery;
  }
  await discover();
  async function index(id, refreshDiscovery = false) {
    if (refreshDiscovery || reports.has(id) || !runs.has(id)) await discover();
    const project = reports.get(id);
    if (project) return {
      kind: "harness", path: project.path,
      summary: () => projectSummary(project),
      files: new Map([["project-run.json", { path: "project-run.json", kind: "harness" }]]),
      sources: new Map(),
    };
    const path = runs.get(id);
    if (!path)
      throw failure("Run was not found under the configured root", 404);
    if (!indexes.has(id)) indexes.set(id, new RunIndex(path, id, rootPath));
    const current = indexes.get(id);
    current.projectAllowed = reportDirectories.get(dirname(path))?.linkedRuntime?.id === id;
    await current.update();
    return current;
  }
  return {
    get root() { return rootPath; },
    get rootStatus() { return rootStatus; },
    async listRuns() {
      await discover();
      const result = [];
      for (const [id, path] of runs) {
        try {
          const report = await readJSON(path, "runtime.json");
          if (report)
            result.push({
              id,
              runtimeId: report.runtimeId,
              label: report.name ?? report.runtimeId ?? id,
              status: report.status ?? "unknown",
              cleanup: report.cleanup ?? "unknown",
              agentCount: (report.agents ?? report.bots ?? []).length,
              modelCount: report.modelTrace?.recorded,
              evidenceCount: report.evidence?.recorded,
            });
        } catch (error) {
          result.push({ id, status: "unreadable", error: error.message });
        }
      }
      for (const { id, report, linkedRuntime } of reports.values()) {
        if (linkedRuntime) continue;
        result.push({
          id, kind: "harness", runId: report.runId, harness: report.harness.id,
          label: report.harness.id, status: report.outcome,
          cleanup: ["complete", "pending"].includes(report.cleanup?.status) ? report.cleanup.status : "unknown",
        });
      }
      return result;
    },
    async summary(id) {
      return (await index(id, true)).summary();
    },
    async timeline(id, options = {}) {
      const current = await index(id);
      if (current.kind !== "harness") return current.timeline(options);
      if (options.focus) throw failure("Record was not found", 404);
      for (const value of [options.from, options.to]) {
        if (value !== undefined && !Number.isSafeInteger(value)) throw failure("Invalid timeline time");
      }
      if (options.from !== undefined && options.to !== undefined && options.from > options.to) throw failure("Invalid timeline range");
      return { spans: [], points: [], total: 0, truncated: false, from: options.from ?? null, to: options.to ?? null };
    },
    async events(id, { cursor, limit = 1000, agentId, memberId, type, query, attention = false } = {}) {
      const current = await index(id);
      if (current.kind === "harness") {
        if (cursor !== "latest") decodeCursor(cursor);
        return { events: [], cursor: encodeCursor({}), hasMore: false, total: 0, runTotal: 0 };
      }
      const filter = current.eventFilter({ agentId, type, query });
      const matches = event => filter(event) && (!attention || needsAttention(event)) &&
        (!memberId || current.agents.get(event.agentId)?.memberId === memberId);
      const total = [...current.sources.values()].reduce((count, source) =>
        count + (source.invalid ? 0 : source.events.reduce((n, event) => n + Number(matches(event)), 0)), 0);
      if (cursor === "latest")
        return {
          events: [],
          cursor: encodeCursor(current.positions()),
          hasMore: false,
          total,
          runTotal: current.total,
        };
      const positions = decodeCursor(cursor);
      const cap = Math.max(
        1,
        Math.min(
          1000,
          Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 1000,
        ),
      );
      const candidates = [];
      for (const [path, source] of current.sources) {
        if (source.invalid) continue;
        const offset = positions[path] ?? 0;
        if (offset > source.position)
          throw failure(
            "Cursor is ahead of its source. Rebuild from the beginning",
            409,
          );
        let low = 0;
        let high = source.events.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (source.events[mid].source.offset < offset) low = mid + 1;
          else high = mid;
        }
        candidates.push({ source, position: low });
      }
      const events = [];
      let hasMore = false;
      for (const candidate of candidates) {
        for (
          ;
          candidate.position < candidate.source.events.length;
          candidate.position++
        ) {
          const event = candidate.source.events[candidate.position];
          const matched = matches(event);
          if (matched && events.length === cap) {
            hasMore = true;
            break;
          }
          positions[event.source.path] =
            event.source.offset + event.source.length;
          if (matched) events.push(event);
        }
        if (hasMore) break;
        positions[candidate.source.path] = candidate.source.position;
      }
      return {
        events,
        cursor: encodeCursor(positions),
        hasMore,
        total,
        runTotal: current.total,
      };
    },
    async detail(id, eventId, { identity: expectedIdentity } = {}) {
      const current = await index(id);
      if (current.kind === "harness") throw failure("Record was not found", 404);
      const relation = current.relations.find((item) => item.id === eventId);
      if (relation?.explicit) return { relation };
      const event = current.byId.get(eventId);
      if (!event) throw failure("Record was not found", 404);
      if (expectedIdentity && event.sourceIdentity !== expectedIdentity) throw failure("Shared record source changed or was replaced", 409);
      const source = current.sources.get(event.source.path);
      if (source?.invalid)
        throw failure(
          "Record source changed or was replaced. Reopen the Viewer to rebuild its index",
          409,
        );
      const data = await readBytes(
        current.path,
        event.source.path,
        event.source.offset,
        Math.min(
          event.source.length,
          event.source.digest ? maxLineBytes : maxBodyBytes,
        ),
        event.source,
      );
      const text = data.text.slice(0, maxBodyBytes);
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        record = text;
      }
      const files = [];
      const contextMatches = [];
      let research;
      if (event.kind === "research") {
        const versions = new Map([[event.candidate, event.sha256], [event.basedOn, event.basedOnSha256]]
          .filter(([candidate, hash]) => candidate && hash));
        const matches = [...current.byId.values()].filter(entry => entry.kind === "research" && entry.id !== event.id &&
          (versions.has(entry.candidate) && versions.get(entry.candidate) === entry.sha256 ||
            versions.has(entry.basedOn) && versions.get(entry.basedOn) === entry.basedOnSha256));
        const candidateEvidence = entry => versions.has(entry.candidate) &&
          versions.get(entry.candidate) === entry.sha256 && /^(?:candidate|train|final)\./.test(entry.operation);
        const related = [
          ...matches.filter(candidateEvidence).sort(compareTimeline),
          ...matches.filter(entry => !candidateEvidence(entry)).sort(compareTimeline),
        ].slice(0, 100).sort(compareTimeline);
        const checked = [];
        for (const [candidate, sha256] of versions) {
          const file = current.researchCandidates.get(candidate);
          const status = file?.sha256 === sha256 ? await current.archivedFileStatus(file, sha256) : "record-mismatch";
          const entry = { path: file?.path ?? `candidates/${candidate}.patch`, sha256, status,
            ...(status === "verified" ? { identity: `sha256:${sha256}` } : {}) };
          if (status === "verified") files.push(entry);
          checked.push(entry);
        }
        research = { related, relatedTotal: matches.length, files: checked };
      }
      if (relation?.messageId && relation.toAgentId) {
        for (const model of current.modelDirectories.values()) {
          if (model.event.agentId !== relation.toAgentId) continue;
          let request;
          try {
            request = await readJSON(current.path, model.event.source.path);
          } catch {
            continue;
          }
          const envelopes = (request?.after?.input ?? []).flatMap(
            collaborationEnvelopes,
          );
          const matches = envelopes.some(
            (envelope) =>
              envelope.id === relation.messageId &&
              envelope.kind === relation.kind &&
              envelope.from === relation.from &&
              (relation.kind !== "result" ||
                (envelope.eventSeq === relation.eventSeq &&
                  envelope.outcome === relation.outcome)),
          );
          if (matches) {
            contextMatches.push({
              recordId: model.event.id,
              requestId: model.event.requestId,
              agentId: model.event.agentId,
              startedAt: model.event.startedAt,
              messageId: relation.messageId,
              source: model.event.source,
            });
            files.push({
              path: model.event.source.path,
              kind: "model",
              agentId: model.event.agentId,
              label: "Actual request containing delivered message ID",
            });
          }
        }
      }
      if (event.kind === "model") {
        const directory = event.source.path.slice(
          0,
          event.source.path.lastIndexOf("/") + 1,
        );
        for (const name of ["request.json", "result.json", "response.txt"])
          files.push({
            path: directory + name,
            kind: "model",
            agentId: event.agentId,
          });
      }
      contextMatches.sort((a, b) =>
        String(a.startedAt).localeCompare(String(b.startedAt)),
      );
      if (event.kind === "service" || event.kind === "service-state") {
        for (const snapshot of current.serviceStates.filter(snapshot => snapshot.serviceId === (record.service ?? record.serviceId))) {
          if (snapshot.path && current.files.has(snapshot.path)) files.push(current.files.get(snapshot.path));
        }
      }
      return {
        event,
        record,
        files,
        ...(event.kind === "service" || event.kind === "service-state" ? {
          serviceStates: current.serviceStates.filter(snapshot => snapshot.serviceId === (record.service ?? record.serviceId)),
        } : {}),
        contextMatches,
        ...(research ? { research } : {}),
        truncated: event.source.length > maxBodyBytes,
      };
    },
    async file(id, path, { offset = 0, limit = maxBodyBytes, identity: expectedIdentity } = {}) {
      const current = await index(id);
      offset = Number(offset);
      limit = Math.min(maxBodyBytes, Number(limit));
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 1
      )
        throw failure("Invalid file range");
      if (
        typeof path !== "string" ||
        isAbsolute(path) ||
        !inside(current.path, resolve(current.path, path))
      )
        throw failure("Path escapes the Run directory", 403);
      if (!current.files.has(path) && !current.sources.has(path)) {
        // Validate links before the allowlist to give a precise boundary failure.
        try {
          const handle = await safeOpen(current.path, path);
          await handle.close();
        } catch (error) {
          if (!missing(error)) throw error;
        }
        throw failure("File is outside recorded evidence", 403);
      }
      const recorded = current.files.get(path);
      const digest = recordedSha256(recorded?.sha256);
      const version = digest ? `sha256:${digest}` : undefined;
      const expectsVersion = expectedIdentity?.startsWith("sha256:");
      if (expectsVersion && expectedIdentity !== version) throw failure("Archived file version changed", 409);
      let handle;
      try {
        handle = await safeOpen(current.path, path);
      } catch (error) {
        if (missing(error)) throw failure("Recorded file is missing", 404);
        throw error;
      }
      let fileIdentity;
      let data;
      try {
        const stat = await handle.stat({ bigint: true });
        const legacyIdentity = !version || expectedIdentity && !expectsVersion ? fileSourceIdentity(path, await handle.stat()) : undefined;
        fileIdentity = version ?? legacyIdentity;
        if (expectedIdentity && expectedIdentity !== fileIdentity && expectedIdentity !== legacyIdentity) {
          throw failure("Shared file source was replaced", 409);
        }
        if (digest) {
          data = await readVerifiedFile(handle, stat, digest, recorded.bytes, offset, limit + 3);
          if (!data) throw failure("Archived file version changed", 409);
        } else {
          const total = Number(stat.size);
          const buffer = Buffer.alloc(Math.max(0, Math.min(limit + 3, total - offset)));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
          if (fileStatSignature(await handle.stat({ bigint: true })) !== fileStatSignature(stat)) {
            throw failure("File source changed while being read", 409);
          }
          data = { content: buffer.subarray(0, bytesRead), total };
        }
      } finally {
        await handle.close();
      }
      const { text, bytesRead } = utf8FilePage(data.content, limit);
      return {
        path,
        identity: fileIdentity,
        text,
        offset,
        nextOffset: offset + bytesRead,
        total: data.total,
        truncated: offset + bytesRead < data.total,
      };
    },
  };
}
