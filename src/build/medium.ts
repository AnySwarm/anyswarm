import type { ManagedDefinition } from '../contracts/ports.js';
import type { Grant, Json } from '../contracts/sdk.js';
import type { SessionTool } from '../sessions/tools.js';
import { failure } from '../contracts/commands.js';

export type MediumOperation = {
  name?: string;
  topic: string;
  effect: 'read' | 'write';
  description: string;
  inputSchema: Json;
};
export interface Access {
  readonly descriptor: MediumDescriptor;
  readonly grants: readonly Grant[];
  readonly tools: readonly SessionTool[];
}
export interface MediumDescriptor extends Access {
  readonly name: string;
  readonly managed: ManagedDefinition;
  only(...operations: string[]): Access;
  forRole(role: string): Access;
}
export type MediumDeclaration = {
  name: string;
  operations: Readonly<Record<string, MediumOperation>>;
  roles?: Readonly<Record<string, readonly string[]>>;
  run: ManagedDefinition['run'];
};
const validName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value);
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
/** Declare routes and projected tools together. Selection only narrows authority. */
export function defineMedium(declaration: MediumDeclaration): MediumDescriptor {
  const { name, run } = declaration;
  if (!validName(name) || typeof run !== 'function') throw failure('INVALID');
  const entries = Object.entries(declaration.operations);
  if (!entries.length || entries.length > 128) throw failure('INVALID');
  const names = new Set<string>();
  const manifest: Record<string, { topic: string; effect: 'read' | 'write' }> = {};
  const tools = new Map<string, SessionTool>();
  for (const [op, definition] of entries) {
    const toolName = definition.name ?? name + '_' + op;
    const schema = definition.inputSchema;
    if (
      !validName(op) ||
      !validName(toolName) ||
      !validName(definition.topic) ||
      !['read', 'write'].includes(definition.effect) ||
      !definition.description?.trim() ||
      !schema ||
      typeof schema !== 'object' ||
      Array.isArray(schema) ||
      (schema as Record<string, Json>).type !== 'object'
    )
      throw failure('INVALID');
    if (names.has(toolName)) throw failure('CONFLICT');
    names.add(toolName);
    manifest[op] = { topic: definition.topic, effect: definition.effect };
    tools.set(
      op,
      freeze({
        name: toolName,
        description: definition.description,
        inputSchema: structuredClone(schema),
        target: { medium: name, topic: definition.topic, op },
      }),
    );
  }
  const roles = new Map(Object.entries(declaration.roles ?? {}).map(([role, ops]) => [role, [...ops]]));
  function validateSelection(ops: readonly string[], duplicate: 'CONFLICT' | 'INVALID') {
    if (!ops.length || ops.some((op) => !tools.has(op))) throw failure('INVALID');
    if (new Set(ops).size !== ops.length) throw failure(duplicate);
  }
  const select = (ops: readonly string[]): Access => {
    validateSelection(ops, 'CONFLICT');
    const topics = new Map<string, string[]>();
    for (const op of ops) {
      const topic = manifest[op].topic;
      topics.set(topic, [...(topics.get(topic) ?? []), op]);
    }
    return Object.freeze({
      descriptor,
      grants: freeze([...topics].map(([topic, ops]) => ({ topic, ops }))),
      tools: Object.freeze(ops.map((op) => tools.get(op)!)),
    });
  };
  for (const [role, ops] of roles) {
    if (!validName(role)) throw failure('INVALID');
    validateSelection(ops, 'INVALID');
  }
  const descriptor = {
    name,
    managed: freeze({ manifest, run }),
    only: (...ops: string[]) => select(ops),
    forRole: (role: string) => {
      const ops = roles.get(role);
      if (!ops) throw failure('INVALID');
      return select(ops);
    },
  } as MediumDescriptor;
  Object.assign(descriptor, select(entries.map(([op]) => op)));
  return Object.freeze(descriptor);
}
