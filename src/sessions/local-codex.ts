import {
  existsSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, delimiter } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  ExecutionEnvironment,
  NativeSettings,
} from "../contracts/session.js";
import type { Workspace } from "../environments/workspace.js";
import type { SessionEvent } from "./turn.js";
import type { Profile } from "../run/options.js";
import type { Agent, Activation } from "../contracts/sdk.js";
import { sessionProfile } from "./index.js";
import { failure } from "../contracts/commands.js";
export type LocalCodexOptions = {
  environment: ExecutionEnvironment;
  workspaces?: Readonly<Record<string, Workspace>>;
  model?: string;
  provider?: string;
  effort?: string;
  permission?: "read-only" | "workspace-write";
  binary?: string;
  accountDirectory?: string;
  authMode?: "chatgpt" | "gateway";
  observe?: (event: SessionEvent) => void;
};
export type LocalProfile = Profile & {
  steer(
    agent: Agent,
    activation: Activation,
    nativeTurn: string,
    text: string,
  ): Promise<{ turnId: string }>;
};
function binaryPath(explicit?: string) {
  if (explicit) {
    if (!isAbsolute(explicit)) throw failure("INVALID");
    return realpathSync(explicit);
  }
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(dir, "codex");
    if (existsSync(path)) return realpathSync(path);
  }
  throw Object.assign(failure("UNAVAILABLE"), {
    hint: "Install Codex and add it to PATH.",
  });
}
export function localCodexProfile(options: LocalCodexOptions): LocalProfile {
  if (!options.environment.trustedLocal) throw failure("UNSUPPORTED");
  if (options.authMode === "gateway" && !options.provider)
    throw failure("INVALID");
  const authorized = process.env.ANYSWARM_CODEX_PROJECT;
  if (authorized !== undefined && (process.platform !== "linux" ||
      options.authMode !== "gateway" || !(options.accountDirectory ?? process.env.CODEX_HOME) || !isAbsolute(authorized) ||
      !Object.values(options.workspaces ?? {}).some(w => w.directory === authorized)))
    throw failure("UNSUPPORTED");
  const selectedAccount =
    options.accountDirectory ??
    process.env.CODEX_HOME ??
    join(homedir(), ".codex");
  if (!isAbsolute(selectedAccount)) throw failure("INVALID");
  let account: string;
  try {
    account = realpathSync(selectedAccount);
  } catch {
    throw Object.assign(Error("MISSING_LOGIN"), { code: "MISSING_LOGIN" });
  }
  const stat = lstatSync(account);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.())
    throw failure("DENIED");
  const binary = binaryPath(options.binary),
    root = join(tmpdir(), "anyswarm-local-codex-" + randomUUID());
  const routes = new Map<
    string,
    { path: string; token: string; activation: string }
  >();
  const settings = (agent: Agent, activation: Activation): NativeSettings => {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const token = randomUUID() + randomUUID();
    const path = join(root, agent.id + ".json");
    routes.set(agent.id, { path, token, activation: activation.id });
    return {
      backend: "codex",
      model: options.model ?? "configured",
      effort: options.effort ?? "medium",
      workspace: options.permission === "read-only" ? "tools-only" : "writable",
      baseUrl: "http://localhost",
      apiKey: "local-sign-in",
      binary,
      localAuth: {
        directory: account,
        provider: options.provider,
        mode: options.authMode ?? "chatgpt",
        configuredModel: !options.model,
        permission: options.permission ?? "workspace-write",
        control: { path, token },
      },
    };
  };
  const profile = sessionProfile({
    environment: options.environment,
    workspaces: options.workspaces,
    settings,
    observe: options.observe,
    command: {
      command: process.execPath,
      args: [new URL("../native-sessions/worker.js", import.meta.url).pathname],
      env: { ANYSWARM_MEMBER: "1", ...(authorized === undefined ? {} : { ANYSWARM_CODEX_PROJECT: authorized }) },
    },
  });
  const originalStop = profile.executor.stop.bind(profile.executor);
  profile.executor = {
    ...profile.executor,
    async stop(agent, request) {
      const state = await originalStop(agent, request);
      if (state === "stopped") {
        const route = routes.get(agent.id);
        if (route) rmSync(route.path, { force: true });
        routes.delete(agent.id);
        if (!routes.size) rmSync(root, { recursive: true, force: true });
      }
      return state;
    },
  };
  return {
    ...profile,
    async steer(agent, activation, nativeTurn, text) {
      const route = routes.get(agent.id);
      if (!route || route.activation !== activation.id)
        throw failure("CONFLICT");
      const { readFileSync } = await import("node:fs");
      let address: { port: number; activation: string };
      try {
        address = JSON.parse(readFileSync(route.path, "utf8"));
      } catch {
        throw failure("UNAVAILABLE");
      }
      if (address.activation !== activation.id) throw failure("CONFLICT");
      const response = await fetch(
        "http://127.0.0.1:" + address.port + "/steer",
        {
          method: "POST",
          headers: {
            "x-anyswarm-control": route.token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            expectedTurnId: nativeTurn,
            text,
            activation: activation.id,
          }),
          signal: AbortSignal.timeout(5000),
          redirect: "error",
        },
      );
      if (!response.ok) throw failure("CONFLICT");
      return response.json() as Promise<{ turnId: string }>;
    },
  };
}
