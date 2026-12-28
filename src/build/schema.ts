import { failure } from '../contracts/commands.js';
import type { Json } from '../contracts/sdk.js';

type Rule = (input: Json) => boolean;
function object(value: Json): value is Record<string, Json> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Deliberately small schema vocabulary. Never silently ignore a constraint. */
export function compileInput(schema: Json) {
  let remaining = 1024;
  function rule(node: Json, depth: number): Rule {
    if (!object(node) || depth > 24 || --remaining < 0) throw failure('INVALID');
    const keys = new Set(['type', 'description', 'title']);
    let check: Rule;
    switch (node.type) {
      case 'string':
        check = (v) => typeof v === 'string';
        break;
      case 'number':
        check = (v) => typeof v === 'number' && Number.isFinite(v);
        break;
      case 'integer':
        check = (v) => Number.isSafeInteger(v);
        break;
      case 'boolean':
        check = (v) => typeof v === 'boolean';
        break;
      case 'null':
        check = (v) => v === null;
        break;
      case 'array': {
        keys.add('items');
        const item = rule(node.items, depth + 1);
        check = (v) => Array.isArray(v) && v.every(item);
        break;
      }
      case 'object': {
        for (const key of ['properties', 'required', 'additionalProperties']) keys.add(key);
        const { properties = {}, required = [], additionalProperties = true } = node;
        if (
          !object(properties) ||
          !Array.isArray(required) ||
          typeof additionalProperties !== 'boolean' ||
          required.some((k) => typeof k !== 'string' || !Object.hasOwn(properties, k)) ||
          new Set(required).size !== required.length
        )
          throw failure('INVALID');
        const fields = new Map(Object.entries(properties).map(([k, v]) => [k, rule(v, depth + 1)]));
        check = (value) =>
          object(value) &&
          required.every((k) => Object.hasOwn(value, k)) &&
          Object.entries(value).every(([k, v]) => fields.get(k)?.(v) ?? additionalProperties);
        break;
      }
      default:
        throw failure('UNSUPPORTED');
    }
    if (Object.keys(node).some((key) => !keys.has(key))) throw failure('UNSUPPORTED');
    return check;
  }
  if (!object(schema) || schema.type !== 'object') throw failure('INVALID');
  const validate = rule(schema, 0);
  return (value: Json) => {
    if (!validate(value)) throw failure('INVALID');
  };
}
