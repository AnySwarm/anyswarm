import { createHash } from "node:crypto";
import { createReadStream, existsSync, realpathSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { disjoint } from "../environments/workspace.js";
import { object, type StateStore, type ObjectValue } from "./common.js";

// Experimental v2 reports profile provenance, not the resolved read set.
// Bind the interpretation of :minimal and :project_roots to the tested Linux client.
const linuxClient = "046cfe6da4cb02263537141873d63f8a7b457062aabc4a47d99a08c37ccec51b";
const features = {
  multi_agent: false, multi_agent_v2: false, goals: false, plugins: false,
  remote_plugin: false, shell_snapshot: false, view_image: false,
  image_generation: false, shell_tool: true, skip_host_skill_discovery: true,
};
const skills = ["review-agent", "create-statusline", "imagegen", "openai-docs", "skill-creator", "skill-installer"];

function check(value: unknown): asserts value {
  if (!value) throw Error("UNSUPPORTED");
}

// The client can otherwise persist Git trust at thread/start. Only accept an
// in-process denial, never a project decision from the account or another layer.
export function projectConfigGuard(cwd: string) {
  const expected = { [cwd]: { trust_level: "untrusted" } };
  let initial: unknown;
  return ({ config, layers }: ObjectValue) => {
    check(equal(object(config).projects, expected) && Array.isArray(layers));
    const flags = layers.filter(layer => layer.name.type === "sessionFlags");
    check(flags.length === 1 && equal(flags[0].config.projects, expected));
    for (const layer of layers)
      check(layer === flags[0] || !Object.hasOwn(layer.config, "projects"));
    const current = { config, layers };
    // Each config/read response is independently decoded. Keep the original in memory.
    if (initial === undefined) initial = current;
    else check(equal(initial, current));
  };
}

export async function projectPermissions(store: StateStore, account: string) {
  const { binary, localAuth: auth } = store.input.settings;
  const cwd = store.cwd;
  check(process.platform === "linux" && binary && auth?.mode === "gateway" &&
    auth.provider && /^[a-zA-Z0-9_-]+$/.test(auth.provider) && !store.input.tools.length &&
    process.env.ANYSWARM_CODEX_PROJECT === cwd);
  const provider = auth.provider;
  for (const path of [cwd, account, store.directory, auth.control?.path]) {
    check(path && /^\/(?:home\/[^/]+|tmp)\/[^/]+/.test(path));
  }
  for (const path of [account, store.directory, auth.control!.path, binary, process.execPath])
    disjoint(cwd, path);
  check(!existsSync(join(cwd, ".codex")) && !existsSync(join(cwd, ".agents")));
  disjoint(cwd, realpathSync(process.env.HOME!));
  const configPath = join(account, "config.toml");
  check(realpathSync(configPath) === configPath && lstatSync(configPath).isFile() &&
    !(lstatSync(account).mode & 0o077));
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(binary)) hash.update(chunk);
  check(hash.digest("hex") === linuxClient);
  const filesystem = {
    ":minimal": "read",
    ":project_roots": auth.permission === "read-only" ? "read" : "write",
    [binary]: "read",
    [process.execPath]: "read",
  };
  const path = dirname(process.execPath) + ":/usr/bin:/bin";
  check([binary, process.execPath].every(p => /^\/[a-zA-Z0-9_@./+-]+$/.test(p) && realpathSync(p) === p));
  const id = "anyswarm_project";
  const verifyProject = projectConfigGuard(cwd);
  const flags = [
    'projects={' + JSON.stringify(cwd) + '={trust_level="untrusted"}}',
    "default_permissions=" + id,
    "permissions." + id + ".filesystem={" + Object.entries(filesystem)
      .map(([key, value]) => JSON.stringify(key) + "=" + JSON.stringify(value)).join(",") + "}",
    "shell_environment_policy.inherit='none'",
    "shell_environment_policy.set={PATH=" + JSON.stringify(path) + "}",
    "allow_login_shell=false",
    "tools.experimental_request_user_input.enabled=false",
    "tools.update_plan.enabled=false",
    "skills.config=[" + skills.map(name => '{name="' + name + '",enabled=false}').join(",") + "]",
    ...Object.entries(features).map(([key, value]) => "features." + key + "=" + value),
  ];
  let accountVersion: string | undefined;
  return {
    id, provider,
    args: flags.flatMap(flag => ["-c", flag]),
    verifyConfig(result: ObjectValue, baseUrl: string) {
      verifyProject(result);
      let target: unknown;
      check(Array.isArray(result.layers));
      for (const layer of result.layers) {
        const type = layer.name.type;
        if (type === "sessionFlags") continue;
        const keys = Object.keys(layer.config);
        if (type === "system") check(!keys.length);
        else {
          check(type === "user" && layer.name.file === configPath && target === undefined &&
            layer.config.model_provider === provider && keys.every(k => ["model", "model_provider", "model_providers"].includes(k)));
          check(typeof layer.version === "string" && (!accountVersion || accountVersion === layer.version));
          accountVersion = layer.version;
          const providers = object(layer.config.model_providers);
          check(equal(Object.keys(providers), [provider]));
          target = object(providers[provider]).base_url;
          check(Object.keys(object(providers[provider])).every(k =>
            ["name", "base_url", "wire_api", "experimental_bearer_token"].includes(k)));
        }
      }
      const config = object(result.config);
      const policy = object(config.shell_environment_policy);
      check(config.default_permissions === id && equal(config.permissions, {
        [id]: { description: null, extends: null, workspace_roots: null,
          filesystem: { glob_scan_max_depth: null, ...filesystem }, network: null, credentials: null },
      }));
      check(config.allow_login_shell === false && config.web_search === "disabled" &&
        config.project_doc_max_bytes === 0 && equal(config.mcp_servers, {}) &&
        policy.inherit === "none" && equal(policy.set, { PATH: path }) &&
        Object.entries(features).every(([key, value]) => object(config.features)[key] === value));
      const gateway = object(object(config.model_providers)[provider]);
      check(gateway.wire_api === "responses" && gateway.base_url === baseUrl && typeof target === "string" &&
        /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1$/.test(target) && URL.canParse(target));
      return target;
    },
    verifySession(session: ObjectValue) {
      check(equal(session.activePermissionProfile, { id, extends: null }) &&
        session.cwd === cwd && equal(session.runtimeWorkspaceRoots, [cwd]) &&
        session.approvalPolicy === "never" && session.approvalsReviewer === "user" &&
        equal(session.instructionSources, []) && object(session.thread).cwd === cwd);
    },
  };
}

export function checkShellTools(payload: ObjectValue) {
  const tools = payload.tools;
  check(Array.isArray(tools) && tools.length === 2 &&
    tools.every(t => t.type === "function") &&
    equal(tools.map(t => t.name).sort(), ["exec_command", "write_stdin"]));
}
