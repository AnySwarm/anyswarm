import { randomUUID } from "node:crypto";
import { writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { startSwarm, type SwarmHandle } from "../../run/index.js";
import type { Profile } from "../../run/options.js";
import type { Member, Swarm, Turn } from "../../contracts/policy.js";
import type { Json, Report } from "../../contracts/sdk.js";
import {
  requireValue,
  type Command,
  type View,
  type MemberState,
} from "./contracts.js";
import { reviewWork, type Reviewer } from "./verification.js";
import { watchRuntime } from "./observations.js";
import {
  peerInstructions,
  continuationInstructions,
  completionSummary,
} from "./prompts.js";
import { treeEvidence, evidenceDigest } from "./evidence.js";
import { ControlStore, type Row } from "./store.js";

type Entry = {
  member: Member;
  state: MemberState;
  note?: string;
  queued?: string[];
  turn?: Turn;
};
type Work = { command: Command; resolve: (value: unknown) => void };
export class InteractiveRun {
  readonly view: View;
  readonly preparation = new AbortController();
  private run?: SwarmHandle;
  private entries = new Map<string, Entry>();
  private queue: Work[] = [];
  private localProfile?: import("../../sessions/local-codex.js").LocalProfile;
  private closing = false;
  private nextName = 0;
  private changes: View["changes"] = [];
  private goalFile?: string;
  private continueRound = 0;
  private lastEvidence = "none";
  private noProgress = 0;
  private paused = false;
  private reviewer?: Reviewer;
  private finalized = false;
  private observation = new AbortController();
  private evidenceTree?: string;
  constructor(
    private row: Row,
    private store: ControlStore,
    private command: Command,
  ) {
    this.view = {
      protocol: 1,
      launch: row.launch,
      projectMode: command.workspace ?? "borrowed",
      status: "starting",
      createdAt: row.created,
      deadline: row.deadline,
      revision: 0,
      goal: command.goal!,
      members: [],
      maxAgents: command.maxAgents ?? 6,
      maxConcurrent:
        command.maxConcurrent ?? Math.min(4, command.maxAgents ?? 6),
      counts: { starting: 0, active: 0, waiting: 0, blocked: 0, stopped: 0 },
      remainingMs: Math.max(0, row.deadline - Date.now()),
      sequence: 0,
      changes: [],
      progress: "starting",
      usage: { inputTokens: null, outputTokens: null, cost: null },
      cwd: row.directory,
    };
    this.note("launch.reserved");
  }
  private note(kind: string, member?: string) {
    this.changes.push({
      sequence: ++this.view.sequence,
      kind,
      member,
      at: Date.now(),
    });
    if (this.changes.length > 256) this.changes.shift();
    this.refresh();
  }
  private refresh() {
    this.view.remainingMs = Math.max(0, this.row.deadline - Date.now());
    this.view.members = [...this.entries.values()].map((e) => ({ ...e.state }));
    const counts = {
      starting: 0,
      active: 0,
      waiting: 0,
      blocked: 0,
      stopped: 0,
    };
    for (const m of this.view.members) {
      if (m.status === "starting") counts.starting++;
      else if (m.status === "busy") counts.active++;
      else if (m.status === "idle" || m.status === "queued") counts.waiting++;
      else if (m.status === "stopped") counts.stopped++;
      else counts.blocked++;
    }
    this.view.counts = counts;
    this.view.changes = [...this.changes];
    this.view.progress =
      this.view.status === "closed"
        ? "closed"
        : counts.active
          ? "working"
          : counts.starting
            ? "starting"
            : counts.blocked
              ? "blocked"
              : "waiting";
    try {
      this.store.update(this.row.launch, this.view);
      this.store.persist(this.store.files(this.row.launch).snapshot, this.view);
    } catch {
      this.view.reason = "RECORDING_FAILED";
      this.closing = true;
      void this.run?.stop().catch(() => {});
    }
  }
  observe(event: {
    agent: { id: string };
    activation: { id: string };
    type: string;
    [key: string]: unknown;
  }) {
    const entry = this.entries.get(event.agent.id);
    if (!entry) return;
    if (event.type === "session" && typeof event.sessionId === "string")
      entry.state.session = event.sessionId;
    if (
      event.type === "event" &&
      event.name === "native.turn.started" &&
      event.data &&
      typeof event.data === "object"
    )
      entry.state.nativeTurn = String(
        (event.data as { turnId?: unknown }).turnId ?? "",
      );
    if (
      event.type === "event" &&
      event.name === "native.failure" &&
      event.data &&
      typeof event.data === "object"
    )
      this.view.reason = String(
        (event.data as { code?: unknown }).code ?? "NATIVE_FAILURE",
      );
    if (
      event.type === "event" &&
      event.name === "native.transport" &&
      event.data &&
      typeof event.data === "object"
    ) {
      const value = event.data as { phase: unknown; code: unknown };
      if (
        typeof value.phase === "string" &&
        typeof value.code === "string" &&
        /^[a-zA-Z0-9/_-]{1,64}$/.test(value.phase) &&
        /^[a-zA-Z0-9_-]{1,64}$/.test(value.code)
      )
        entry.state.diagnostic = { phase: value.phase, code: value.code };
    }
    if (event.type === "final") {
      entry.state.output = completionSummary;
    }
    this.refresh();
  }
  recordPreparationFailure() {
    requireValue(this.view.status === "closed" && !this.run && !this.view.run);
    this.note("managed.preparation-failed-before-start");
  }
  async start(
    profile: Profile,
    directory: string,
    projectId?: string,
    reviewer?: Reviewer,
  ) {
    this.reviewer = reviewer;
    this.localProfile =
      profile as import("../../sessions/local-codex.js").LocalProfile;
    const baseline = treeEvidence(directory);
    this.view.tree = {
      baseline,
      current: baseline,
      attribution: "observed-only",
    };
    requireValue(!this.closing && Date.now() < this.row.deadline, "EXPIRED");
    this.view.projectId = projectId;
    this.view.resultDirectory = directory;
    if (process.platform !== "darwin" && this.command.permission !== "read-only")
      this.goalFile = join(
        directory,
        ".anyswarm-goal-" + this.row.launch + ".md",
      );
    this.writeGoal();
    const max = () => Math.max(1, this.row.deadline - Date.now());
    this.run = await startSwarm(
      {
        profiles: {
          peer: { ...profile, externalControl: true, externalInput: true },
        },
        timeout: max(),
        maxConcurrent: this.view.maxConcurrent,
        limits: {
          maxMembers: this.view.maxAgents,
          maxActivations: this.command.maxActivations ?? 4096,
          maxQueue: this.command.maxQueue ?? 128,
          turnMs: Math.min(this.command.turnMs ?? 1800000, max()),
        },
        cleanupMs: 10000,
      },
      {
        name: "interactive-swarm",
        failures: "handle",
        tickMs: 100,
        setup: async (s) => {
          for (
            let i = 0;
            i <
            (this.command.count ??
              (this.command.action === "create"
                ? 0
                : Math.min(4, this.view.maxAgents)));
            i++
          ) {
            if (this.closing) break;
            await this.spawn(s);
          }
        },
        onEvent: async (s, event) => {
          if (event.kind === "open") {
            this.view.status = "open";
            this.note("run.ready");
          }
          if ("agent" in event) {
            const entry = this.entries.get(event.agent.id);
            if (entry) {
              if (
                event.kind === "accepted" &&
                !["stopping", "stopped"].includes(entry.state.status)
              ) {
                entry.state.status = "busy";
                entry.state.activation = event.turn.id;
                entry.turn = event.turn;
              }
              if (
                [
                  "settled",
                  "failed",
                  "cancelled",
                  "refused",
                  "unknown",
                ].includes(event.kind)
              ) {
                if (!["stopped", "stopping"].includes(entry.state.status))
                  entry.state.status =
                    event.kind === "unknown"
                      ? "unknown"
                      : ["failed", "refused"].includes(event.kind)
                        ? "failed"
                        : "idle";
                if (["failed", "refused", "unknown"].includes(event.kind)) {
                  this.paused = true;
                  if (!["MISSING_LOGIN", "GATEWAY_PROVIDER_MISMATCH"].includes(this.view.reason ?? "")) this.view.reason =
                    event.kind === "refused"
                      ? "INPUT_REFUSED"
                      : event.kind === "failed"
                        ? "MEMBER_FAILED"
                        : "WRITERS_UNCERTAIN";
                }
                entry.state.outcome = event.kind;
                entry.state.activation = undefined;
                entry.state.nativeTurn = undefined;
                if (event.kind === "settled")
                  entry.state.confirmedRevision = entry.state.revision;
                if (
                  entry.queued &&
                  !this.closing &&
                  !["stopped", "stopping", "unknown", "failed"].includes(
                    entry.state.status,
                  )
                ) {
                  const note = entry.queued.shift();
                  if (!entry.queued.length) entry.queued = undefined;
                  await this.input(s, entry, note);
                }
              }
              this.note("turn." + event.kind, entry.state.id);
            }
          }
          while (this.queue.length && !this.closing) {
            const item = this.queue.shift()!;
            try {
              item.resolve(await this.perform(s, item.command));
            } catch (e) {
              item.resolve({
                error: (e as { code?: string }).code ?? "UNAVAILABLE",
              });
            }
          }
          if (
            this.command.continue &&
            !this.paused &&
            !this.closing &&
            this.entries.size &&
            [...this.entries.values()].every(
              (e) => e.state.status === "idle" || e.state.status === "stopped",
            )
          )
            await this.continueWork(s);
        },
      },
    );
    this.view.run = this.run.run.id;
    void watchRuntime(
      this.run,
      (kind, cursor) => {
        this.view.runtime = { cursor, coverage: "structural" };
        this.note("runtime." + kind);
      },
      this.observation.signal,
    ).catch(() => {
      this.view.reason = "OBSERVATION_UNAVAILABLE";
    });
    this.note("run.allocated");
    if (this.closing) void this.run.stop();
    let report = await this.run.result();
    this.closing = true;
    this.preparation.abort();
    this.observation.abort();
    this.view.report = report as unknown as Json;
    this.view.status = "closing";
    this.view.reason ??=
      report.resources === "pending" ? "WRITERS_UNCERTAIN" : report.outcome;
    for (const e of this.entries.values())
      e.state.status = report.inventory?.members.find(
        (m) => m.agent.id === e.member.id,
      )?.released
        ? "stopped"
        : "unknown";
    await this.collectHandoff(report);
    const newer = this.view.report as unknown as Report | undefined;
    if (report.resources !== "released" && newer?.resources === "released") {
      report = newer;
      for (const entry of this.entries.values())
        entry.state.status = report.inventory?.members.find(
          (member) => member.agent.id === entry.member.id,
        )?.released
          ? "stopped"
          : "unknown";
      await this.collectHandoff(report);
    }
    this.view.report = report as unknown as Json;
    this.finalized = true;
    this.view.status =
      report.resources === "released" && this.finalized ? "closed" : "closing";
    this.note("run.closed");
    try {
      const bytes = await this.run.exportRecord();
      writeFileSync(this.store.files(this.row.launch).record, bytes, {
        mode: 0o600,
      });
    } catch {
      this.view.reason = "RECORDING_FAILED";
      this.refresh();
    }
    for (const work of this.queue.splice(0)) work.resolve({ error: "CLOSING" });
  }
  private async collectHandoff(report: Report) {
    const handoff = await reviewWork(
      this.view.resultDirectory!,
      [...this.entries.values()].map((entry) => entry.state),
      "handoff",
      report.resources === "released" ? this.reviewer : undefined,
    );
    if (report.resources !== "released" || report.execution !== "stopped") {
      handoff.state = "blocked";
      handoff.reason = "WRITERS_UNCERTAIN";
      for (const check of handoff.checks) check.stale = true;
    }
    const { tasks: _, ...summary } = handoff;
    this.view.handoff = summary;
    if (this.view.tree && this.view.resultDirectory)
      this.view.tree.current = treeEvidence(this.view.resultDirectory);
  }
  private writeGoal() {
    if (!this.goalFile) return;
    const temp = this.goalFile + "." + randomUUID();
    writeFileSync(
      temp,
      `# Shared goal\n\nRevision ${this.view.revision}\n\n${this.view.goal}\n`,
      { mode: 0o600 },
    );
    renameSync(temp, this.goalFile);
  }
  private prompt(note?: string) {
    return [
      `Shared goal revision ${this.view.revision}`,
      this.view.goal,
      peerInstructions,
      ...(note ? [note] : []),
    ].join("\n\n");
  }
  private async spawn(s: Pick<Swarm, "spawn" | "input">) {
    requireValue(
      ![...this.entries.values()].some(
        (e) => e.state.status === "unknown" || e.state.status === "stopping",
      ),
      "WRITERS_UNCERTAIN",
    );
    requireValue(
      [...this.entries.values()].filter((e) => e.state.status !== "stopped")
        .length < this.view.maxAgents,
      "FULL",
    );
    const name = "peer-" + this.nextName++;
    const member = await s.spawn({
      name,
      profile: "peer",
      workspace: "project",
    });
    const entry: Entry = {
      member,
      state: {
        id: member.id,
        name,
        status: "idle",
        revision: this.view.revision,
      },
    };
    this.entries.set(member.id, entry);
    this.note("member.ready", member.id);
    if (this.closing) {
      return member.id;
    }
    await this.input(s, entry);
    return member.id;
  }
  private async input(s: Pick<Swarm, "input">, entry: Entry, note?: string) {
    const turn = await s.input(entry.member, process.platform === "darwin"
      ? `Member: ${entry.state.name}\nOnly use the listed project tools. No shell or project scripts.\n${this.prompt(note)}`
      : this.prompt(note));
    entry.state.revision = this.view.revision;
    entry.turn = turn;
    entry.state.activation = turn.id;
    entry.state.status = "queued";
    this.note("input.queued", entry.state.id);
    return turn.id;
  }
  private async continueWork(s: Swarm) {
    const review = await reviewWork(
      this.view.resultDirectory!,
      [...this.entries.values()].map((entry) => entry.state),
      "continue",
      this.reviewer,
      this.preparation.signal,
    );
    if (this.closing) return;
    const { tasks, ...summary } = review;
    this.view.verification = summary;
    this.view.evidence = [
      {
        path: "SWARM-EVIDENCE.md",
        sha256: review.evidenceSha256,
        changed: review.evidenceSha256 !== this.lastEvidence,
      },
    ];
    this.evidenceTree = review.inputSha256;
    this.noProgress =
      review.evidenceSha256 === this.lastEvidence ? this.noProgress + 1 : 0;
    this.lastEvidence = review.evidenceSha256;
    if (review.state === "verified") {
      this.paused = true;
      this.view.reason = "VERIFIED";
      this.refresh();
      await s.finish({ verified: true });
      return;
    }
    if (review.state === "blocked") {
      this.paused = true;
      this.view.reason = review.reason ?? "BLOCKED";
      this.refresh();
      return;
    }
    if (this.noProgress >= 2) {
      this.paused = true;
      this.view.reason = "NO_NEW_EVIDENCE";
      this.refresh();
      return;
    }
    if (this.continueRound++ >= 32) {
      this.paused = true;
      this.view.reason = "FOLLOWUP_LIMIT";
      this.refresh();
      return;
    }
    for (const task of tasks) {
      if (this.closing) break;
      const entry = this.entry(task.member);
      if (entry.state.status === "idle")
        await this.input(
          s,
          entry,
          continuationInstructions + "\n\n" + task.message,
        );
    }
    if (!tasks.length) {
      this.paused = true;
      this.view.reason = "NO_ELIGIBLE_FOLLOWUP";
      this.refresh();
    }
  }
  private async perform(s: Swarm, c: Command): Promise<unknown> {
    if (c.action === "spawn") {
      const members = [];
      for (let i = 0; i < (c.count ?? 1); i++)
        try {
          members.push({ id: await this.spawn(s), status: "ready" });
        } catch (error) {
          members.push({
            status: "failed",
            error: (error as { code?: string }).code ?? "UNAVAILABLE",
          });
          break;
        }
      return { members };
    }
    requireValue(c.action === "send");
    requireValue(
      c.expectedRevision === undefined ||
        c.expectedRevision === this.view.revision,
      "CONFLICT",
    );
    const targets = c.member
      ? [this.entry(c.member)]
      : [...this.entries.values()].filter(
          (e) => !["stopped", "stopping"].includes(e.state.status),
        );
    if (!c.member) {
      this.view.goal = c.goal ?? c.message!;
      this.view.revision++;
      this.noProgress = 0;
      this.paused = false;
      this.view.reason = undefined;
      this.writeGoal();
      this.note("goal.updated");
    }
    const result: {
      member: string;
      status: string;
      revision?: number;
      turn?: string;
      error?: string;
    }[] = [];
    if (c.redirect) {
      for (const entry of targets) {
        entry.queued = undefined;
        entry.state.status = "stopping";
      }
      // Start every Host fence before waiting for any writer to stop.
      const stopped = await Promise.allSettled(
        targets.map((entry) => this.run!.stopAgent(entry.member)),
      );
      targets.forEach((entry, index) => {
        const receipt = stopped[index];
        entry.state.status =
          receipt.status === "fulfilled" && receipt.value.status === "confirmed"
            ? "stopped"
            : "unknown";
        result.push({ member: entry.state.id, status: entry.state.status });
      });
      if (targets.some((entry) => entry.state.status !== "stopped")) {
        this.view.reason = "WRITERS_UNCERTAIN";
        this.refresh();
        return { revision: this.view.revision, members: result };
      }
      const replacements = [];
      for (const entry of targets) {
        try {
          replacements.push({
            member: entry.state.id,
            replacement: await this.spawn(s),
            status: "replaced",
          });
        } catch (error) {
          replacements.push({
            member: entry.state.id,
            status: "failed",
            error: (error as { code?: string }).code ?? "UNAVAILABLE",
          });
        }
      }
      this.refresh();
      return { revision: this.view.revision, members: replacements };
    }
    for (const entry of targets) {
      try {
        if (["busy", "queued", "starting"].includes(entry.state.status)) {
          const local = this.localProfile;
          if (
            local?.steer &&
            entry.turn &&
            entry.state.nativeTurn &&
            c.expectedTurnId
          ) {
            if (c.expectedTurnId !== entry.state.nativeTurn) {
              result.push({ member: entry.state.id, status: "conflict" });
              continue;
            }
            try {
              await local.steer(
                entry.member,
                entry.turn,
                entry.state.nativeTurn,
                this.prompt(c.member ? c.message : undefined),
              );
              entry.state.revision = this.view.revision;
              result.push({
                member: entry.state.id,
                status: "native-accepted",
                revision: this.view.revision,
              });
              continue;
            } catch (error) {
              result.push({
                member: entry.state.id,
                status:
                  (error as { code?: string }).code === "CONFLICT"
                    ? "conflict"
                    : "unknown",
              });
              continue;
            }
          }
          if ((entry.queued?.length ?? 0) >= (this.command.maxQueue ?? 128)) {
            result.push({ member: entry.state.id, status: "full" });
            continue;
          }
          (entry.queued ??= []).push(c.message ?? c.goal!);
          result.push({
            member: entry.state.id,
            status: "queued",
            revision: this.view.revision,
          });
        } else if (["idle", "failed"].includes(entry.state.status)) {
          const turn = await this.input(
            s,
            entry,
            c.member ? c.message : undefined,
          );
          result.push({
            member: entry.state.id,
            status: "queued",
            turn,
            revision: this.view.revision,
          });
        } else result.push({ member: entry.state.id, status: "unavailable" });
      } catch (error) {
        result.push({
          member: entry.state.id,
          status: "refused",
          error: (error as { code?: string }).code ?? "UNAVAILABLE",
        });
      }
    }
    this.refresh();
    return { revision: this.view.revision, members: result };
  }
  private entry(id: string) {
    const e =
      this.entries.get(id) ??
      [...this.entries.values()].find((e) => e.state.name === id);
    requireValue(e, "NOT_FOUND");
    return e;
  }
  async action(command: Command): Promise<unknown> {
    if (command.action === "list" || command.action === "inspect")
      return this.snapshot(command);
    if (command.action === "close") {
      if (this.view.status === "closed")
        return { status: "confirmed", remaining: [] };
      this.closing = true;
      this.preparation.abort();
      this.view.status = "closing";
      this.note("close.requested");
      if (!this.run) return { status: "closing" };
      await this.run.stop();
      const report = await this.run.reconcile();
      this.view.report = report as unknown as Json;
      this.view.status = "closing";
      if (report.resources === "released" && this.finalized) {
        await this.collectHandoff(report);
        this.view.status = "closed";
      }
      if (
        report.resources === "released" &&
        this.view.reason === "WRITERS_UNCERTAIN"
      )
        this.view.reason = report.outcome;
      for (const entry of this.entries.values())
        entry.state.status = report.inventory?.members.find(
          (member) => member.agent.id === entry.member.id,
        )?.released
          ? "stopped"
          : "unknown";
      this.refresh();
      return {
        status: report.resources === "released" ? "confirmed" : "unknown",
        remaining: report.unresolved,
      };
    }
    requireValue(
      !this.closing && !["closing", "closed"].includes(this.view.status),
      "CLOSING",
    );
    if (command.action === "interrupt" || command.action === "stop") {
      const e = this.entry(command.member!);
      if (command.action === "stop") {
        e.queued = undefined;
        e.state.status = "stopping";
        const result = await this.run!.stopAgent(e.member);
        e.state.status = result.status === "confirmed" ? "stopped" : "unknown";
        this.note("member.stopped", e.state.id);
        return result;
      }
      requireValue(
        e.state.activation === command.expectedTurnId && e.turn,
        "CONFLICT",
      );
      e.queued = undefined;
      const result = await this.run!.interrupt(e.member, e.turn);
      this.note("turn.interrupted", e.state.id);
      return result;
    }
    requireValue(this.queue.length < (this.command.maxQueue ?? 128), "FULL");
    return new Promise((resolve) => {
      this.queue.push({ command, resolve });
      void this.run?.tick().catch(() => {});
    });
  }
  snapshot(command: Command) {
    if (this.view.tree && this.view.resultDirectory) {
      this.view.tree.current = treeEvidence(this.view.resultDirectory);
      if (
        this.evidenceTree &&
        evidenceDigest(this.view.tree.current) !== this.evidenceTree
      )
        this.view.reason ??= "EVIDENCE_STALE";
    }
    this.refresh();
    const value = structuredClone(this.view);
    if (command.member)
      value.members = value.members.filter(
        (m) => m.id === command.member || m.name === command.member,
      );
    const cursor =
      command.cursor ??
      (command.client
        ? this.store.cursor(this.row.launch, command.client)
        : undefined);
    if (cursor !== undefined) {
      value.changes = value.changes.filter((c) => c.sequence > cursor);
      if (cursor < this.view.sequence - 256) value.reason = "GAP_REFRESH";
    }
    if (command.client)
      this.store.saveCursor(
        this.row.launch,
        command.client,
        this.view.sequence,
      );
    return value;
  }
}
