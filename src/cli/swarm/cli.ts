import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { control } from "./client.js";
import { requireValue, type Command } from "./contracts.js";
const numbers = [
  "count",
  "max-agents",
  "max-concurrent",
  "time-ms",
  "turn-ms",
  "max-activations",
  "max-queue",
  "expected-revision",
  "cursor",
];
const strings = [
  "request-id",
  "run",
  "member",
  "goal",
  "message",
  "workspace",
  "backend",
  "model",
  "provider",
  "auth-mode",
  "responses-url",
  "effort",
  "permission",
  "deployment",
  "expected-turn-id",
  "client",
  "cwd",
  "json",
  "codex-binary",
  "account-directory",
];
const camel = (key: string) =>
  key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
export async function swarmCli(args: string[]) {
  if (args[0] === "--help" || !args.length)
    return {
      usage:
        "anyswarm swarm <start|create|list|inspect|spawn|send|interrupt|stop|close> --json <JSON> [--cwd <project>]\nanyswarm swarm mcp\nStart requires --goal and --time-ms. Local Codex uses the existing sign-in. Use --request-id to retry a mutation. On macOS Codex is tools-only, read-only by default. --permission workspace-write permits bounded project text writes. No shell or scripts. Optional --responses-url http://127.0.0.1:PORT/v1 requires --model and ANYSWARM_RESPONSES_KEY.",
    };
  if (args[0] === "mcp") {
    const { serveMcp } = await import("./mcp.js");
    await serveMcp();
    return undefined;
  }
  const parsed = parseArgs({
    args: args.slice(1),
    allowPositionals: true,
    options: {
      ...Object.fromEntries(
        [...numbers, ...strings].map((k) => [
          k,
          { type: "string" as const, multiple: true },
        ]),
      ),
      redirect: { type: "boolean" },
      continue: { type: "boolean" },
    },
  });
  const values = parsed.values as Record<
    string,
    string[] | boolean | undefined
  >;
  const positionals = parsed.positionals;
  requireValue(
    positionals.length === 0 &&
      Object.values(values).every((v) => !Array.isArray(v) || v.length === 1),
  );
  const supplied = values.json ? JSON.parse((values.json as string[])[0]) : {};
  requireValue(
    supplied && typeof supplied === "object" && !Array.isArray(supplied),
  );
  const command = { ...supplied, action: args[0] } as Command;
  for (const [key, value] of Object.entries(values)) {
    if (["json", "cwd"].includes(key)) continue;
    (command as unknown as Record<string, unknown>)[camel(key)] =
      numbers.includes(key)
        ? Number((value as string[])[0])
        : Array.isArray(value)
          ? value[0]
          : value;
  }
  return control(
    command,
    values.cwd ? resolve((values.cwd as string[])[0]) : process.cwd(),
    true,
  );
}
