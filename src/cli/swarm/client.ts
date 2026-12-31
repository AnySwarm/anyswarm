import { spawn } from "node:child_process";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { ControlStore, projectIdentity, type Row } from "./store.js";
import { isLeafHost, requireDirectoryHost } from "../../process/store.js";
import { validate } from "./validate.js";
import { requireValue, type Command, type View } from "./contracts.js";
export const proof = (token: string, challenge: string) =>
  createHmac("sha256", token).update(challenge).digest("hex");
async function request(row: Row, command: Command, project: string) {
  requireValue(row.port && row.pid && row.project === project, "UNREACHABLE");
  const origin = "http://127.0.0.1:" + row.port;
  const challenge = randomUUID();
  const hello = await fetch(origin + "/challenge?nonce=" + challenge, {
    signal: AbortSignal.timeout(750),
    redirect: "error",
  });
  const reply = (await hello.json()) as {
    launch?: string;
    project?: string;
    protocol?: number;
    proof?: string;
  };
  requireValue(
    reply.launch === row.launch &&
      reply.project === project &&
      reply.protocol === 1 &&
      reply.proof === proof(row.token, challenge),
    "ENDPOINT_MISMATCH",
  );
  const response = await fetch(origin + "/command", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-anyswarm-control": row.token,
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(2000),
    redirect: "error",
  });
  requireValue(response.ok, "UNAVAILABLE");
  return response.json();
}
export async function control(
  input: unknown,
  cwd = process.cwd(),
  trusted = false,
): Promise<unknown> {
  requireValue(!process.env.ANYSWARM_MEMBER, "DENIED");
  const command = validate(input, trusted);
  const darwin = isLeafHost();
  if (command.action === "start" || command.action === "create") {
    if (darwin) {
      const { checkDarwin } = await import("./darwin-pair.js");
      checkDarwin(command);
      command.permission ??= "read-only";
    } else requireDirectoryHost();
  }
  const project = projectIdentity(cwd);
  const authorized = process.env.ANYSWARM_CODEX_PROJECT;
  if (authorized !== undefined) {
    requireValue(process.platform === "linux" && authorized === project.directory, "DENIED");
    if (command.action === "start" || command.action === "create") {
      requireValue(!command.deployment && command.backend !== "script" &&
        command.workspace !== "managed" && command.authMode === "gateway", "UNSUPPORTED");
      // Internal launch identity. Never accepted from JSON or MCP.
      Object.assign(command, { projectOnly: true });
    }
  }
  const store = new ControlStore();
  try {
    if (command.action === "start" || command.action === "create") {
      const receipt = darwin
        ? await (await import("./darwin-pair.js")).reservePair(store, project, command)
        : store.reserve(project, command);
      if (receipt.created) {
        const owner = fileURLToPath(new URL("./owner.js", import.meta.url));
        const child = spawn(
          process.execPath,
          [owner, store.root, receipt.launch],
          {
            cwd: project.directory,
            detached: true,
            stdio: "ignore",
            env: {
              PATH: process.env.PATH ?? "/usr/bin:/bin",
              HOME: process.env.HOME,
              ...(darwin ? { GIT_CONFIG_NOSYSTEM: "1" } : {}),
              ...(command.responsesUrl ? { ANYSWARM_RESPONSES_KEY: process.env.ANYSWARM_RESPONSES_KEY } : {}),
              ANYSWARM_CODEX_PROJECT: authorized,
              CODEX_HOME: process.env.CODEX_HOME,
              ANYSWARM_CONTROL_ROOT: store.root,
            },
          },
        );
        child.on("error", () => {
          const repair = new ControlStore(store.root);
          try {
            repair.failLaunch(receipt.launch);
          } finally {
            repair.close();
          }
        });
        child.unref();
      }
      return {
        ...receipt,
        ...(darwin ? { permission: command.permission, shell: false,
          tools: ["project_read", "project_check", ...(command.permission === "workspace-write" ? ["project_write"] : [])] } : {}),
        protocol: 1,
        projectMode: command.workspace ?? "borrowed",
        maxAgents: command.maxAgents ?? 6,
        maxConcurrent:
          command.maxConcurrent ?? Math.min(4, command.maxAgents ?? 6),
      };
    }
    const all = store.rows(project.identity);
    const rows = command.run ? [store.row(command.run)] : all;
    requireValue(
      rows.every((r) => r.project === project.identity &&
        (authorized === undefined || JSON.parse(r.config).projectOnly === true)),
      "DENIED",
    );
    if (command.action === "list" && !command.run)
      return {
        protocol: 1,
        cwd: project.directory,
        runs: await Promise.all(
          rows.map(async (row) => {
            try {
              return await request(
                row,
                { ...command, action: "inspect" },
                project.identity,
              );
            } catch {
              return offline(row);
            }
          }),
        ),
      };
    requireValue(rows.length === 1, rows.length ? "AMBIGUOUS" : "NOT_FOUND");
    const row = rows[0];
    try {
      return await request(row, command, project.identity);
    } catch (error) {
      if (["list", "inspect"].includes(command.action)) return offline(row);
      const receipt = store.command(row.launch, command, false);
      if (receipt.existing)
        return {
          requestId: command.requestId,
          status: receipt.state,
          result: receipt.result,
        };
      if (command.action === "close" && !row.port) {
        store.command(row.launch, command);
        if (!row.pid) store.closeReserved(row.launch, command.requestId!);
        else store.requestClose(row.launch, command.requestId);
        return {
          requestId: command.requestId,
          status: "pending",
          launch: row.launch,
          run: row.run ?? undefined,
        };
      }
      if (command.action === "close" && row.state === "closed")
        return { status: "confirmed", result: offline(row) };
      requireValue(false, (error as { code?: string }).code ?? "UNREACHABLE");
    }
  } finally {
    store.close();
  }
}
function offline(row: Row) {
  const view = row.view ? (JSON.parse(row.view) as View) : undefined;
  return view
    ? {
        ...view,
        status: view.status === "closed" ? "closed" : "unreachable",
        progress: view.status === "closed" ? "closed" : "blocked",
        reason: view.status === "closed" ? view.reason : "OWNER_UNREACHABLE",
        remainingMs: Math.max(0, row.deadline - Date.now()),
        readOnly: true,
      }
    : {
        protocol: 1,
        launch: row.launch,
        run: row.run ?? undefined,
        status: row.state === "reserved" ? "starting" : "unreachable",
        deadline: row.deadline,
        readOnly: true,
        reason:
          row.state === "unreachable" && !row.pid
            ? "BACKGROUND_UNAVAILABLE"
            : "OWNER_UNREACHABLE",
        hint: !row.pid
          ? "The host did not start a background owner. Use an independently supervised terminal outside a descendant-reaping sandbox; do not replay this request."
          : undefined,
      };
}
