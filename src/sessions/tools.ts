import { toolChecks } from '../build/medium.js';
import { createHash } from 'node:crypto';
import { commandCode, failure } from '../contracts/commands.js';
import type { Agent, AgentPort, Json } from '../contracts/sdk.js';
import type { NativeCall, NativeReply, NativeTool } from '../contracts/session.js';
import { stableStringify } from '../protocol/stable-json.js';

/** The trusted application fixes the destination. Input fields are never interpreted as authority. */
export interface SessionTool extends NativeTool {
  target:
    | { medium: string; topic: string; op: string; stream?: boolean }
    | { action: 'spawn' | 'startChild'; rule: string }
    | { action: 'bind'; rule: string; preset: string };
  /** Return a stable domain identity for a mutating operation that can be retried across turns. */
  requestKey?: (input: Json) => string;
}

type Reply = NativeReply & { operationId?: string; effect?: string };

function requestId(...parts: string[]) {
  return 'session-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function fields(input: Json) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('INVALID');
  return input as Record<string, Json>;
}

export function declarations(tools: readonly SessionTool[]) {
  if (tools.length > 128) throw failure('FULL');
  const names = new Set<string>();
  return tools.map(tool => {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool.name) || !tool.description?.trim() || names.has(tool.name))
      throw failure('INVALID');
    names.add(tool.name);
    fields(tool.inputSchema);
    const destination = tool.target;
    const nonempty = (value: string) => typeof value === 'string' && value.trim().length > 0;
    if ('medium' in destination) {
      if (![destination.medium, destination.topic, destination.op].every(nonempty) ||
          (destination.stream && !['read', 'append'].includes(destination.op))) throw failure('INVALID');
    } else if (!['spawn', 'bind', 'startChild'].includes(destination.action) || !nonempty(destination.rule) ||
        (destination.action === 'bind' && !nonempty(destination.preset))) throw failure('INVALID');
    const { requestKey, ...definition } = tool;
    return { ...structuredClone(definition), requestKey };
  });
}

// A descriptor can narrow a deployed list. Never replace a deployment's
// destination, schema or request-key function with one supplied by a Program.
export function selectTools(available: readonly SessionTool[] | undefined, requested: readonly SessionTool[] | undefined) {
  if (!requested) return available ?? [];
  if (!available) return requested;
  return requested.map(tool => {
    const known = available.find(t => t.name === tool.name);
    if (!known || stableStringify(known.target) !== stableStringify(tool.target) ||
        stableStringify(known.inputSchema) !== stableStringify(tool.inputSchema))
      throw Object.assign(failure('UNSUPPORTED'), { tool: tool.name });
    const check = toolChecks.get(tool);
    if (!check) return known;
    const selected = { ...known };
    toolChecks.set(selected, check);
    return selected;
  });
}

/** One projection per live port. A prior thread may still remember a removed tool. */
export async function project(port: AgentPort, tools: readonly SessionTool[], children: Map<string, Agent>) {
  const bindings = await port.bindings();
  const allowed = new Map<string, SessionTool>();
  const visible: NativeTool[] = [];
  const ids = new Map<string, string>();
  for (const tool of tools) {
    const { name, description, inputSchema, target } = tool;
    if ('medium' in target && !bindings.some(b => b.name === target.medium &&
        b.grants.some(g => g.topic === target.topic && g.ops.includes(target.op)))) continue;
    allowed.set(name, tool);
    visible.push({ name, description, inputSchema });
  }

  async function invoke(call: NativeCall): Promise<Reply> {
    const { id, name, arguments: args } = call;
    const result = { type: 'result' as const, id };
    try {
      const tool = allowed.get(name);
      if (!tool) throw failure('DENIED');
      const intent = stableStringify([name, args]);
      if (ids.has(id) && ids.get(id) !== intent) throw failure('CONFLICT');
      ids.set(id, intent);
      const target = tool.target;
      const input = fields(args);
      toolChecks.get(tool)?.(args);
      const key = tool.requestKey?.(structuredClone(args));
      if (tool.requestKey && (typeof key !== 'string' || !key)) throw failure('INVALID');
      const req = { requestId: key ? requestId('domain', name, key) : requestId('call', port.activation.id, id) };
      if ('medium' in target) {
        const binding = bindings.find(b => b.name === target.medium)!;
        const { topic, op } = target;
        // A stream routes by topic in its input. Do not let an argument select
        // another stream even if this member has independent grants there.
        if (op === 'read' || op === 'append') {
          if ('topic' in input && input.topic !== topic) throw failure('DENIED');
        }
        // A custom Medium can also call an operation "read". Preserve its
        // declared argument object unless deployment explicitly targets a stream.
        const payload = target.stream ? { ...input, topic } : input;
        const { value, operationId, effect } = await port.invoke(binding.medium, op, payload, req);
        return { ...result, ok: true, value, operationId, effect };
      }
      if (target.action === 'spawn') {
        const child = await port.spawn(target.rule, req);
        children.set(child.id, child);
        return { ...result, ok: true, value: { childId: child.id } };
      }
      const child = typeof input.childId === 'string' && children.get(input.childId);
      if (!child) throw failure('DENIED');
      if (target.action === 'bind') {
        const binding = await port.bind(child, target.rule, target.preset, { ...req, ifVersion: 0 });
        return { ...result, ok: true, value: { childId: child.id, version: binding.version } };
      }
      if (target.action !== 'startChild') throw failure('INVALID');
      const start = await port.startChild(child, target.rule, req);
      return { ...result, ok: true, value: { childId: child.id, activationId: start.id } };
    } catch (error) {
      const { operationId } = (error ?? {}) as { operationId?: string };
      return { ...result, ok: false, code: commandCode(error, 'INVALID'), ...(operationId && { operationId }) };
    }
  }
  return { visible, invoke };
}
