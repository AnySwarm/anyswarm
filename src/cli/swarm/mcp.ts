import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { control } from "./client.js";
import { actions } from "./contracts.js";
export const toolSchema = {
  type: "object",
  properties: {
    requestId: { type: "string" },
    run: { type: "string" },
    member: { type: "string" },
    goal: { type: "string" },
    message: { type: "string" },
    count: { type: "integer" },
    maxAgents: { type: "integer" },
    maxConcurrent: { type: "integer" },
    timeMs: { type: "integer" },
    turnMs: { type: "integer" },
    maxActivations: { type: "integer" },
    maxQueue: { type: "integer" },
    workspace: { enum: ["borrowed", "managed"] },
    model: { type: "string" },
    provider: { type: "string", pattern: "^[a-zA-Z0-9_.-]{1,128}$" },
    authMode: { enum: ["chatgpt", "gateway"] },
    effort: { type: "string" },
    permission: { enum: ["read-only", "workspace-write"] },
    expectedRevision: { type: "integer" },
    expectedTurnId: { type: "string" },
    redirect: { type: "boolean" },
    continue: { type: "boolean" },
    cursor: { type: "integer" },
    client: { type: "string" },
  },
  additionalProperties: false,
};
export async function serveMcp() {
  const client = "mcp-" + randomUUID();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const emit = (value: unknown) =>
    process.stdout.write(JSON.stringify(value) + "\n");
  for await (const line of lines) {
    let frame: {
      id?: unknown;
      method?: string;
      params?: { name?: string; arguments?: unknown };
    };
    try {
      frame = JSON.parse(line);
    } catch {
      emit({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Invalid JSON" },
      });
      continue;
    }
    if (frame.id === undefined) continue;
    try {
      let result: unknown;
      if (frame.method === "initialize")
        result = {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "anyswarm-control", version: "1" },
        };
      else if (frame.method === "ping") result = {};
      else if (frame.method === "tools/list")
        result = {
          tools: actions.map((action) => ({
            name: "swarm_" + action,
            description:
              "AnySwarm " +
              action +
              ". Use the same requestId for retries. Inspect receipts before retrying.",
            inputSchema: toolSchema,
          })),
        };
      else if (frame.method === "tools/call") {
        const action = frame.params?.name?.replace(/^swarm_/, "");
        if (!actions.includes(action as (typeof actions)[number]))
          throw Error("Unknown tool");
        const value = await control(
          { client, ...(frame.params?.arguments as object), action },
          process.cwd(),
        );
        result = {
          content: [{ type: "text", text: JSON.stringify(value) }],
          isError: !!(value as { error?: unknown })?.error,
        };
      } else {
        emit({
          jsonrpc: "2.0",
          id: frame.id,
          error: { code: -32601, message: "Unknown method" },
        });
        continue;
      }
      emit({ jsonrpc: "2.0", id: frame.id, result });
    } catch (error) {
      emit({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: (error as { code?: string }).code ?? "UNAVAILABLE",
              }),
            },
          ],
          isError: true,
        },
      });
    }
  }
}
