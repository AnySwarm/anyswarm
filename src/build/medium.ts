import { compileInput } from './schema.js';
import type { ManagedDefinition, AttachedMedium } from '../contracts/ports.js';
import type { Grant, Json } from '../contracts/sdk.js';
import type { SessionTool } from '../sessions/tools.js';
import { failure } from '../contracts/commands.js';

export type MediumOperation = {
  name?: string;
  topic: string;
  effect: 'read' | 'write';
  description: string;
  inputSchema: Json;
  normalize?(input: Json): Json;
};
export interface Access {
  readonly descriptor: MediumDescriptor;
  readonly grants: readonly Grant[];
  readonly tools: readonly SessionTool[];
}
export interface MediumDescriptor extends Access {
  readonly name: string;
  readonly managed?: ManagedDefinition;
  readonly attached?: string;
  readonly connect?: () => AttachedMedium;
  readonly watch?: (notify: () => void) => () => void;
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
export type RoutedMedium = {
  name: string;
  tools: readonly SessionTool[];
  /** Explicit older native argument shapes. Current client declarations remain unchanged. */
  compatibleInputs?: Readonly<Record<string, Json>>;
  roleTools?: Readonly<Record<string, readonly SessionTool[]>>;
  watch?: (notify: () => void) => () => void;
  grants?: readonly Grant[];
  roles?: MediumDeclaration['roles'];
} & (
  | { managed: ManagedDefinition; attached?: never }
  | { attached: string; connect?: () => AttachedMedium; managed?: never }
);

/** Declare routes and projected tools together. Selection only narrows authority. */
export function defineMedium(
  declaration: MediumDeclaration | (RoutedMedium & { managed: ManagedDefinition }),
): MediumDescriptor & { managed: ManagedDefinition };
export function defineMedium(declaration: RoutedMedium): MediumDescriptor;
export function defineMedium(declaration: MediumDeclaration | RoutedMedium): MediumDescriptor {
  const { name } = declaration;
  if (!validName(name)) throw failure('INVALID');
  const routes = new Map<string, string>();
  const tools: SessionTool[] = [];
  const names = new Set<string>();
  function route(op: string, topic: string) {
    if (!validName(op) || !validName(topic)) throw failure('INVALID');
    if (routes.has(op) && routes.get(op) !== topic) throw failure('CONFLICT');
    routes.set(op, topic);
  }
  const byRole = new Map<string, readonly SessionTool[]>();
  function register(tool: SessionTool, destination = tools, reserved = names) {
    const { target, inputSchema } = tool;
    if (
      !('medium' in target) ||
      target.medium !== name ||
      !validName(tool.name) ||
      !tool.description?.trim() ||
      !inputSchema ||
      typeof inputSchema !== 'object' ||
      Array.isArray(inputSchema) ||
      (inputSchema as Record<string, Json>).type !== 'object'
    )
      throw failure('INVALID');
    if (reserved.has(tool.name)) throw failure('CONFLICT');
    reserved.add(tool.name);
    route(target.op, target.topic);
    const copy = freeze({ ...tool, target: { ...target }, inputSchema: structuredClone(inputSchema) });
    if (!('operations' in declaration)) {
      const validate = compileInput(copy.inputSchema);
      const legacy = declaration.compatibleInputs?.[tool.name];
      if (legacy === undefined) toolChecks.set(copy, validate);
      else {
        const compat = compileInput(structuredClone(legacy));
        toolChecks.set(copy, (input) => {
          try {
            validate(input);
          } catch {
            compat(input);
          }
        });
      }
    }
    destination.push(copy);
  }
  let managed: ManagedDefinition | undefined, attached: string | undefined;
  if ('operations' in declaration) {
    const { run, operations } = declaration;
    if (typeof run !== 'function' || 'tools' in declaration) throw failure('INVALID');
    const manifest: Record<string, { topic: string; effect: 'read' | 'write' }> = {};
    for (const [op, { name: alias, topic, effect, description, inputSchema }] of Object.entries(operations)) {
      if (!['read', 'write'].includes(effect)) throw failure('INVALID');
      register({
        name: alias ?? name + '_' + op,
        description,
        inputSchema,
        target: { medium: name, topic, op },
      });
      manifest[op] = { topic, effect };
    }
    const checks = new Map(
      Object.entries(operations).map(([key, { inputSchema, normalize }]) => [
        key,
        { validate: compileInput(inputSchema), normalize },
      ]),
    );
    managed = freeze({
      manifest,
      run(tx, command) {
        const route = checks.get(command.op);
        if (!route) throw failure('DENIED');
        const input = route.normalize ? route.normalize(command.input) : command.input;
        route.validate(input);
        return run(tx, { ...command, input });
      },
    } as ManagedDefinition);
  } else {
    ({ managed, attached } = declaration);
    if (managed ? attached !== undefined : !validName(attached)) throw failure('INVALID');
    for (const { topic, ops } of declaration.grants ?? []) for (const op of ops) route(op, topic);
    for (const tool of declaration.tools) register(tool);
    for (const [role, defs] of Object.entries(declaration.roleTools ?? {})) {
      const ops = declaration.roles?.[role];
      if (!ops || tools.length) throw failure('INVALID');
      const list: SessionTool[] = [],
        reserved = new Set<string>();
      for (const tool of defs) {
        if (!('op' in tool.target) || !ops.includes(tool.target.op)) throw failure('DENIED');
        register(tool, list, reserved);
      }
      byRole.set(role, Object.freeze(list));
    }
    if (managed)
      for (const [op, topic] of routes) if (managed.manifest[op]?.topic !== topic) throw failure('INVALID');
  }
  if (!routes.size || routes.size > 128) throw failure('INVALID');
  const roles = new Map(Object.entries(declaration.roles ?? {}).map(([role, ops]) => [role, [...ops]]));
  function validateSelection(ops: readonly string[], duplicate: 'CONFLICT' | 'INVALID') {
    if (!ops.length || ops.some((op) => !routes.has(op))) throw failure('INVALID');
    if (new Set(ops).size !== ops.length) throw failure(duplicate);
  }
  const select = (ops: readonly string[], role?: string): Access => {
    validateSelection(ops, 'CONFLICT');
    const topics = new Map<string, string[]>();
    for (const op of ops) {
      const topic = routes.get(op)!;
      topics.set(topic, [...(topics.get(topic) ?? []), op]);
    }
    return Object.freeze({
      descriptor,
      grants: freeze([...topics].map(([topic, ops]) => ({ topic, ops }))),
      tools: Object.freeze(
        (role ? (byRole.get(role) ?? tools) : tools).filter(
          (t) => 'medium' in t.target && ops.includes(t.target.op),
        ),
      ),
    });
  };
  for (const [role, ops] of roles) {
    if (!validName(role)) throw failure('INVALID');
    validateSelection(ops, 'INVALID');
  }
  const descriptor = {
    name,
    managed,
    attached,
    connect: 'connect' in declaration ? declaration.connect : undefined,
    watch: 'watch' in declaration ? declaration.watch : undefined,
    only: (...ops: string[]) => select(ops),
    forRole: (role: string) => {
      const ops = roles.get(role);
      if (!ops) throw failure('INVALID');
      return select(ops, role);
    },
  } as MediumDescriptor;
  Object.assign(descriptor, select([...routes.keys()]));
  return Object.freeze(descriptor);
}

/** @internal Tool arguments are checked separately from the advanced AgentPort protocol. */
export const toolChecks = new WeakMap<SessionTool, (input: Json) => void>();
