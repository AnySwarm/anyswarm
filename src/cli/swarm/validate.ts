import { randomUUID } from "node:crypto";
import { actions, requireValue, type Command } from "./contracts.js";
const keys = new Set([
  "action",
  "requestId",
  "run",
  "member",
  "goal",
  "message",
  "count",
  "maxAgents",
  "maxConcurrent",
  "timeMs",
  "turnMs",
  "maxActivations",
  "maxQueue",
  "expectedRevision",
  "expectedTurnId",
  "redirect",
  "continue",
  "workspace",
  "backend",
  "model",
  "provider",
  "authMode",
  "responsesUrl",
  "effort",
  "permission",
  "deployment",
  "cursor",
  "client",
  "codexBinary",
  "accountDirectory",
]);
export function validate(input: unknown, trusted = false): Command {
  requireValue(input && typeof input === "object" && !Array.isArray(input));
  const x = input as Command;
  if (x.responsesUrl !== undefined) {
    requireValue(trusted && process.platform === "darwin" && ["start", "create"].includes(x.action), "DENIED");
    requireValue(typeof x.responsesUrl === "string" && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1$/.test(x.responsesUrl) &&
      URL.canParse(x.responsesUrl) && !!x.model && !x.provider && !!process.env.ANYSWARM_RESPONSES_KEY?.trim());
  }
  requireValue(Object.keys(x).every((k) => keys.has(k)));
  requireValue(actions.includes(x.action));
  for (const key of [
    "requestId",
    "run",
    "member",
    "expectedTurnId",
    "client",
  ] as const)
    if (x[key] !== undefined)
      requireValue(/^[a-zA-Z0-9_.:-]{1,160}$/.test(x[key]!));
  for (const key of ["goal", "message"] as const)
    if (x[key] !== undefined)
      requireValue(
        typeof x[key] === "string" &&
          x[key]!.trim().length > 0 &&
          Buffer.byteLength(x[key]!) <= 32768,
      );
  for (const key of [
    "count",
    "maxAgents",
    "maxConcurrent",
    "timeMs",
    "turnMs",
    "maxActivations",
    "maxQueue",
    "expectedRevision",
    "cursor",
  ] as const)
    if (x[key] !== undefined)
      requireValue(
        Number.isSafeInteger(x[key]) && x[key]! >= 0 && x[key]! <= 2147483647,
      );
  for (const key of ["redirect", "continue"] as const)
    if (x[key] !== undefined) requireValue(typeof x[key] === "boolean");
  requireValue(!x.workspace || ["borrowed", "managed"].includes(x.workspace));
  requireValue(!x.backend || ["codex", "script"].includes(x.backend));
  requireValue(
    !x.permission || ["read-only", "workspace-write"].includes(x.permission),
  );
  if (x.authMode !== undefined)
    requireValue(["chatgpt", "gateway"].includes(x.authMode));
  if (x.authMode === "gateway") requireValue(x.provider, "INVALID");
  for (const key of ["codexBinary", "accountDirectory"] as const)
    requireValue(
      x[key] === undefined || (trusted && typeof x[key] === "string"),
      "DENIED",
    );
  requireValue(
    x.deployment === undefined || (trusted && typeof x.deployment === "string"),
    "DENIED",
  );
  for (const key of ["model", "provider", "effort"] as const)
    if (x[key] !== undefined)
      requireValue(
        typeof x[key] === "string" && /^[a-zA-Z0-9_.:/-]{1,128}$/.test(x[key]!),
      );
  if (x.provider !== undefined) requireValue(/^[a-zA-Z0-9_.-]{1,128}$/.test(x.provider));
  if (["start", "create"].includes(x.action)) {
    requireValue(x.goal && x.timeMs && x.timeMs <= 24 * 3600000);
    requireValue((x.maxAgents ?? 6) > 0 && (x.maxAgents ?? 6) <= 64);
    requireValue(
      (x.maxConcurrent ?? Math.min(4, x.maxAgents ?? 6)) > 0 &&
        (x.maxConcurrent ?? Math.min(4, x.maxAgents ?? 6)) <=
          (x.maxAgents ?? 6),
    );
    requireValue(
      (x.count ??
        (x.action === "create" ? 0 : Math.min(4, x.maxAgents ?? 6))) <=
        (x.maxAgents ?? 6),
    );
  }
  for (const key of ["turnMs", "maxActivations", "maxQueue"] as const)
    if (x[key] !== undefined) requireValue(x[key]! > 0);
  if (x.action === "spawn") requireValue((x.count ?? 1) > 0);
  if (x.action === "send") requireValue(x.message || x.goal);
  if (["interrupt", "stop"].includes(x.action)) requireValue(x.member);
  if (x.action === "interrupt") requireValue(x.expectedTurnId, "CONFLICT");
  return { ...x, requestId: x.requestId ?? randomUUID() };
}
