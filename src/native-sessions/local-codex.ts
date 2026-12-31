import { projectPermissions } from "./project-permissions.js";
import { sharedResponsesRoute } from "./responses-route.js";
import type { Json } from "../contracts/sdk.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import type { NativeInput } from "../contracts/session.js";
import { object, RpcProcess, StateStore, text, type Emit, type Invoke, digest, serialCalls } from "./common.js";

/** Explicit local sign-in. The account directory is referenced in place, never copied. */
export async function localCodexTurn(
  input: NativeInput,
  store: StateStore,
  emit: Emit,
  controlled?: { connect(args: string[], account: string): RpcProcess; invoke: Invoke },
): Promise<string> {
  const auth = input.settings.localAuth;
  if (!auth) throw Error("INVALID");
  if (!["read-only", "workspace-write"].includes(auth.permission))
    throw Error("UNSUPPORTED");
  const directory = realpathSync(auth.directory);
  const scope = process.env.ANYSWARM_CODEX_PROJECT === undefined
    ? undefined : await projectPermissions(store, directory);
  if (scope && controlled) throw Error("UNSUPPORTED");
  let admitted: { model: string; target: string } | undefined;
  const route = scope ? await sharedResponsesRoute(input.settings, store,
    { account: directory, admitted: () => admitted }) : undefined;
  const args = [
    "app-server",
    ...(scope && route ? [...scope.args, "-c",
      "model_providers." + scope.provider + ".base_url=" + JSON.stringify(route.baseUrl)] : []),
    ...(auth.provider && auth.mode !== "gateway"
      ? ["-c", "model_provider=" + JSON.stringify(auth.provider)]
      : []),
    "-c",
    "sqlite_home=" + JSON.stringify(store.directory),
    "-c",
    "log_dir=" + JSON.stringify(store.directory),
    "-c",
    "mcp_servers={}",
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    'web_search="disabled"',
  ];
  const rpc = controlled ? controlled.connect(args, directory) : new RpcProcess(
    input.settings.binary!,
    args,
    { HOME: process.env.HOME!, CODEX_HOME: directory, ANYSWARM_MEMBER: "1", ...(scope ? { PATH: "/usr/bin:/bin" } : {}) },
    store.directory,
  );
  const request = async (method: string, params: unknown) => {
    try {
      return await rpc.request(method, params);
    } catch (error) {
      const rpcCode = (error as { rpcCode?: unknown }).rpcCode;
      emit({
        type: "event",
        name: "native.transport",
        data: {
          phase: method,
          code:
            typeof rpcCode === "number" && Number.isSafeInteger(rpcCode)
              ? "RPC_" + rpcCode
              : "UNAVAILABLE",
        },
      });
      throw error;
    }
  };
  let threadId: string | undefined,
    turnId: string | undefined,
    answer: string | undefined;
  const done = Promise.withResolvers<string>();
  void done.promise.catch(() => {});
  const serial = serialCalls();
  rpc.onRequest = async frame => {
    if (!controlled || frame.method !== "item/tool/call") return { decision: "decline" };
    const p = object(frame.params);
    if (!threadId || p.threadId !== threadId || (turnId && p.turnId !== turnId)) throw Error("DENIED");
    turnId ??= text(p.turnId);
    const name = text(p.tool);
    if (!input.tools.some(t => t.name === name)) throw Error("DENIED");
    return serial(async () => {
      const reply = await controlled.invoke(digest([input.activation, text(p.callId)]), name, p.arguments as Json);
      return { success: reply.ok, contentItems: [{ type: "inputText", text: JSON.stringify(reply.ok ? reply.value : { code: reply.code }) }] };
    });
  };
  rpc.onNotice = (frame) => {
    try {
      const p = object(frame.params);
      if (p.threadId !== threadId) return;
      if (frame.method === "turn/started") {
        const id = text(object(p.turn).id);
        if (turnId && turnId !== id) throw Error("CONFLICT");
        turnId = id;
        emit({
          type: "event",
          name: "native.turn.started",
          data: { turnId, activation: input.activation.id },
        });
      }
      if (frame.method === "item/completed" && p.turnId === turnId) {
        const item = object(p.item);
        if (
          item.type === "agentMessage" &&
          item.phase !== "commentary" &&
          typeof item.text === "string"
        )
          answer = item.text;
        if (["commandExecution", "fileChange"].includes(String(item.type)))
          emit({
            type: "event",
            name: "native.effect",
            data: {
              type: String(item.type),
              status: String(item.status ?? ""),
              id: String(item.id ?? ""),
            },
          });
      }
      if (frame.method === "turn/completed") {
        const turn = object(p.turn);
        if (turn.status !== "completed") {
          const info = turn.error && object(turn.error).codexErrorInfo;
          const allowed = new Set([
            "unauthorized",
            "rateLimitExceeded",
            "modelNotFound",
            "sandboxError",
            "serverOverloaded",
            "usageLimitExceeded",
            "internalServerError",
          ]);
          const code =
            typeof info === "string" && allowed.has(info)
              ? info
              : info && typeof info === "object"
                ? ([
                    "httpConnectionFailed",
                    "responseStreamConnectionFailed",
                    "responseStreamDisconnected",
                    "responseTooManyFailedAttempts",
                  ].find((key) => Object.hasOwn(info, key)) ?? "UNAVAILABLE")
                : "UNAVAILABLE";
          emit({
            type: "event",
            name: "native.transport",
            data: { phase: "turn/completed", code },
          });
        }

        if (
          turn.id !== turnId ||
          turn.status !== "completed" ||
          !answer?.trim()
        )
          throw Error("UNAVAILABLE");
        emit({
          type: "event",
          name: "native.turn",
          data: { turnId: turnId!, status: "completed" },
        });
        done.resolve(answer);
      }
      if (frame.method === "thread/closed") throw Error("UNAVAILABLE");
    } catch {
      done.reject(Error("UNAVAILABLE"));
    }
  };
  rpc.child.once("close", () => done.reject(Error("UNAVAILABLE")));
  const server = auth.control
    ? createServer(async (req, res) => {
        try {
          const token = Buffer.from(
              String(req.headers["x-anyswarm-control"] ?? ""),
            ),
            expected = Buffer.from(auth.control!.token);
          if (
            token.length !== expected.length ||
            !timingSafeEqual(token, expected) ||
            req.url !== "/steer" ||
            req.method !== "POST"
          )
            throw Error();
          let content = "";
          for await (const chunk of req) {
            content += chunk;
            if (content.length > 32768) throw Error();
          }
          const c = JSON.parse(content);
          if (
            !turnId ||
            c.activation !== input.activation.id ||
            c.expectedTurnId !== turnId ||
            typeof c.text !== "string"
          )
            throw Error();
          const result = object(
            await request("turn/steer", {
              threadId,
              expectedTurnId: turnId,
              input: [{ type: "text", text: c.text, text_elements: [] }],
            }),
          );
          if (result.turnId !== turnId) throw Error();
          res
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ turnId }));
        } catch {
          res.writeHead(409).end();
        }
      })
    : undefined;
  try {
    await request("initialize", {
      clientInfo: { name: "anyswarm-local-login", version: "1" },
      capabilities: { experimentalApi: true },
    });
    rpc.send({ method: "initialized", params: {} });
    let account: Record<string, unknown> = {};
    try {
      account = object(await request("account/read", { refreshToken: false }));
    } catch (error) {
      if (
        auth.mode !== "gateway" ||
        typeof (error as { rpcCode?: unknown }).rpcCode !== "number"
      )
        throw error;
    }
    if (
      auth.mode !== "gateway" &&
      (!account.account || object(account.account).type !== "chatgpt")
    )
      throw Error("MISSING_LOGIN");
    const readConfig = async () => object(await request("config/read",
      scope ? { cwd: store.cwd, includeLayers: true } : { includeLayers: false }));
    const initial = await readConfig();
    const config = object(initial.config);
    const provider = auth.provider ?? text(config.model_provider ?? "openai");
    if (auth.mode === "gateway" && config.model_provider !== provider)
      throw Object.assign(Error("GATEWAY_PROVIDER_MISMATCH"), {
        code: "GATEWAY_PROVIDER_MISMATCH",
      });
    const target = scope?.verifyConfig(initial, route!.baseUrl);
    let selectedModel = config.model;
    if (auth.configuredModel && typeof selectedModel !== "string") {
      if (scope) throw Error("UNSUPPORTED");
      const models = object(await request("model/list", {}));
      selectedModel = (
        models.data as { model: string; isDefault: boolean }[]
      ).find((model) => model.isDefault)?.model;
    }
    const model = auth.configuredModel
      ? text(selectedModel)
      : input.settings.model;
    if (scope && target) {
      const data = object(await request("skills/list", { cwds: [store.cwd], forceReload: true })).data;
      if (!Array.isArray(data) || data.length !== 1 || data[0].cwd !== store.cwd ||
          data[0].errors?.length || !data[0].skills.every((s: { enabled: boolean }) => s.enabled === false))
        throw Error("UNSUPPORTED");
    }
    const options = {
      cwd: controlled ? store.directory : store.cwd,
      model,
      modelProvider: provider,
      approvalPolicy: "never",
      approvalsReviewer: "user",
      ...(scope ? { permissions: scope.id } : { sandbox: auth.permission }),
      config: scope && route ? {
        [`model_providers.${scope.provider}.http_headers`]: { "X-AnySwarm-Route": route.apiKey },
      } : {
        "features.multi_agent": false,
        "features.multi_agent_v2": false,
        "features.plugins": false,
        "features.remote_plugin": false,
        "features.goals": false,
        "features.shell_tool": !controlled,
        "features.apply_patch_freeform":
          !controlled && input.settings.workspace === "writable",
        "sandbox_workspace_write.writable_roots": [store.cwd],
        "sandbox_workspace_write.network_access": false,
        "sandbox_workspace_write.exclude_tmpdir_env_var": true,
        "sandbox_workspace_write.exclude_slash_tmp": true,
        mcp_servers: {},
      },
    };
    const session = object(
      await request(store.previous ? "thread/resume" : "thread/start", {
        ...options,
        ...(store.previous
          ? { threadId: store.previous.id, excludeTurns: true }
          : {
              ephemeral: false,
              allowProviderModelFallback: false,
              dynamicTools: controlled ? input.tools.map(t => ({ type: "function", ...t, deferLoading: false })) : [],
            }),
      }),
    );
    const thread = object(session.thread),
      sandbox = object(session.sandbox);
    if (
      auth.mode === "gateway" &&
      (typeof session.modelProvider !== "string" ||
        session.modelProvider !== provider ||
        typeof thread.modelProvider !== "string" ||
        thread.modelProvider !== provider)
    )
      throw Object.assign(Error("GATEWAY_PROVIDER_MISMATCH"), {
        code: "GATEWAY_PROVIDER_MISMATCH",
      });
    threadId = text(thread.id);
    if (store.previous && threadId !== store.previous.id)
      throw Error("CONFLICT");
    const kind =
      auth.permission === "read-only" ? "readOnly" : "workspaceWrite";
    if (sandbox.type !== kind || sandbox.networkAccess !== false)
      throw Error("UNSUPPORTED");
    if (
      kind === "workspaceWrite" &&
      (sandbox.excludeTmpdirEnvVar !== true ||
        sandbox.excludeSlashTmp !== true ||
        !Array.isArray(sandbox.writableRoots) ||
        sandbox.writableRoots.some((p) => p !== store.cwd))
    )
      throw Error("UNSUPPORTED");
    if (scope) {
      scope.verifySession(session);
      const current = await readConfig();
      if (session.model !== model || scope.verifyConfig(current, route!.baseUrl) !== target ||
          object(current.config).model_provider !== provider)
        throw Error("UNSUPPORTED");
    }
    store.save(threadId);
    emit({
      type: "session",
      backend: "codex",
      sessionId: threadId,
      resumed: !!store.previous,
    });
    emit({
      type: "event",
      name: "native.permissions",
      data: { sandbox: kind, network: false, localLogin: true, ...(scope ? { projectOnly: true } : {}) },
    });
    if (server) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("UNAVAILABLE");
      writeFileSync(
        auth.control!.path,
        JSON.stringify({ port: address.port, activation: input.activation.id }),
        { mode: 0o600 },
      );
    }
    if (target) admitted = { model, target };
    const reply = object(
      await request("turn/start", {
        threadId,
        effort: input.settings.effort,
        approvalPolicy: "never",
        ...(scope ? { permissions: scope.id } : { sandboxPolicy:
          kind === "readOnly"
            ? { type: "readOnly" }
            : {
                type: "workspaceWrite",
                writableRoots: [store.cwd],
                networkAccess: false,
                excludeTmpdirEnvVar: true,
                excludeSlashTmp: true,
              } }),
        input: [{ type: "text", text: input.prompt, text_elements: [] }],
      }),
    );
    const id = text(object(reply.turn).id);
    if (turnId && turnId !== id) throw Error("CONFLICT");
    turnId = id;
    return await done.promise;
  } finally {
    admitted = undefined;
    route?.close();
    server?.closeAllConnections();
    server?.close();
    if (auth.control) rmSync(auth.control.path, { force: true });
    await rpc.close();
  }
}
