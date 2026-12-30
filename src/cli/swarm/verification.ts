import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

import { boundedRegular } from "./files.js";
import { treeEvidence, evidenceDigest } from "./evidence.js";
import type { MemberState } from "./contracts.js";
export type Check = {
  name: string;
  exitCode: number | null;
  status: "passed" | "failed" | "unavailable";
  scope: "git" | "task";
  inputSha256: string;
  stale: boolean;
};
export type Review = {
  state: "verified" | "blocked" | "remaining";
  reason?: string;
  checks: Check[];
  tasks: { member: string; message: string }[];
  evidenceSha256: string;
  inputSha256: string;
};
export type ReviewContext = {
  directory: string;
  members: readonly MemberState[];
  signal: AbortSignal;
  phase: "continue" | "handoff";
  inputSha256: string;
};
/** Only operator-approved deployment code can supply authoritative task verification. */
export type Reviewer = (context: ReviewContext) => Promise<
  Pick<Review, "state" | "reason" | "tasks"> & {
    checks: { name: string; exitCode: number | null }[];
  }
>;
function section(text: string, name: string) {
  const match = new RegExp(
    "(?:^|\\n)(?:#{1,6}\\s*)?" +
      "(?:" +
      name +
      ")" +
      "\\s*[:\\n]([^]*?)(?=\\n#{1,6}\\s|$)",
    "i",
  ).exec(text);
  const body = match?.[1]?.trim() ?? "";
  return /^(?:none|nothing|no blockers|complete|done)[.!\s]*$/i.test(body)
    ? ""
    : body;
}
export async function reviewWork(
  directory: string,
  members: readonly MemberState[],
  phase: "continue" | "handoff",
  reviewer?: Reviewer,
  signal?: AbortSignal,
): Promise<Review> {
  const before = treeEvidence(directory),
    inputSha256 = evidenceDigest(before);
  const evidence =
    boundedRegular(directory, "SWARM-EVIDENCE.md", 65536)?.toString("utf8") ??
    "";
  const evidenceSha256 = evidence
    ? createHash("sha256").update(evidence).digest("hex")
    : "none";
  let gitExit: number | null = null;
  if (before.scope === "git-dirty")
    try {
      execFileSync(
        "git",
        [
          "--no-pager",
          "-c",
          "core.fsmonitor=false",
          "-C",
          directory,
          "diff",
          "--check",
        ],
        { timeout: 3000, stdio: "ignore" },
      );
      gitExit = 0;
    } catch (error) {
      gitExit =
        typeof (error as { status?: unknown }).status === "number"
          ? (error as { status: number }).status
          : null;
    }
  const checks: Check[] = [
    {
      name: "git diff --check",
      exitCode: gitExit,
      scope: "git",
      status:
        gitExit === null ? "unavailable" : gitExit === 0 ? "passed" : "failed",
      inputSha256,
      stale: !before.complete,
    },
  ];
  let decision: Pick<Review, "state" | "reason" | "tasks">;
  if (reviewer) {
    const timeout = AbortSignal.timeout(5000),
      stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const result = await Promise.race([
        reviewer({
          directory,
          members: structuredClone(members),
          phase,
          signal: stop,
          inputSha256,
        }),
        new Promise<never>((_, reject) =>
          stop.addEventListener(
            "abort",
            () => reject(Error("VERIFY_TIMEOUT")),
            { once: true },
          ),
        ),
      ]);
      if (
        !["verified", "blocked", "remaining"].includes(result.state) ||
        !Array.isArray(result.checks) ||
        result.checks.length > 64 ||
        !Array.isArray(result.tasks) ||
        result.tasks.length > 64
      )
        throw Error("INVALID");
      for (const check of result.checks) {
        if (
          typeof check.name !== "string" ||
          check.name.length > 128 ||
          (check.exitCode !== null && !Number.isSafeInteger(check.exitCode))
        )
          throw Error("INVALID");
        checks.push({
          name: check.name,
          exitCode: check.exitCode,
          scope: "task",
          status:
            check.exitCode === null
              ? "unavailable"
              : check.exitCode === 0
                ? "passed"
                : "failed",
          inputSha256,
          stale: !before.complete,
        });
      }
      decision = {
        state: result.state,
        reason:
          typeof result.reason === "string" &&
          /^[A-Z0-9_]{1,64}$/.test(result.reason)
            ? result.reason
            : undefined,
        tasks: result.tasks.filter(
          (task) =>
            members.some(
              (member) =>
                member.id === task.member || member.name === task.member,
            ) &&
            typeof task.message === "string" &&
            Buffer.byteLength(task.message) <= 32768,
        ),
      };
      if (
        result.state === "verified" &&
        (!result.checks.length ||
          result.checks.some((check) => check.exitCode !== 0))
      )
        decision = {
          state: "blocked",
          reason: "VERIFICATION_INCOMPLETE",
          tasks: [],
        };
    } catch {
      decision = {
        state: "blocked",
        reason: "VERIFIER_UNAVAILABLE",
        tasks: [],
      };
    }
  } else {
    const remaining = section(evidence, "remaining(?: work)?"),
      blocked = section(evidence, "blockers?|blocked");
    if (blocked)
      decision = { state: "blocked", reason: "REPORTED_BLOCKER", tasks: [] };
    else if (!remaining)
      decision = {
        state: "blocked",
        reason: evidence ? "OWNER_VERIFICATION_REQUIRED" : "EVIDENCE_REQUIRED",
        tasks: [],
      };
    else {
      const idle = members.filter((member) => member.status === "idle");
      const named = idle.flatMap((member) => {
        const line = remaining
          .split("\n")
          .find(
            (line) => line.includes(member.name) || line.includes(member.id),
          );
        return line ? [{ member: member.id, message: line }] : [];
      });
      decision = {
        state: "remaining",
        tasks: named.length
          ? named
          : idle
              .slice(0, 1)
              .map((member) => ({ member: member.id, message: remaining })),
      };
    }
  }
  const after = treeEvidence(directory),
    stale =
      !before.complete ||
      !after.complete ||
      evidenceDigest(after) !== inputSha256;
  if (stale) {
    for (const check of checks) check.stale = true;
    if (decision.state === "verified")
      decision = { state: "blocked", reason: "EVIDENCE_STALE", tasks: [] };
  }
  if (
    checks.some(
      (check) =>
        check.status === "failed" ||
        (check.scope === "task" && check.status === "unavailable"),
    ) &&
    decision.state === "verified"
  )
    decision = { state: "blocked", reason: "CHECK_FAILED", tasks: [] };
  return { ...decision, checks, evidenceSha256, inputSha256 };
}
