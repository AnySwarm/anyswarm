import { createHash } from 'node:crypto';
import type { Publication } from './store.js';
type Message = Publication & { address: string };
export interface EvidenceSeal {
  roots: string[];
  nodes: { address: string; sha256: string; kind: 'resource' | 'message' }[];
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const content = (message: Message) =>
  JSON.stringify({
    address: message.address,
    subtask: message.subtask,
    artifact: message.artifact,
    rationale: message.rationale,
    references: message.references,
  });

/** Local evidence integrity checker, separate from ranking and model rhetoric.
 * A seal proves the bytes cited transitively are still available, not that a
 * natural-language conclusion is true or that a model actually understood it. */
export function sealEvidence(
  roots: readonly string[],
  messages: readonly Message[],
  resources: ReadonlyMap<string, string>,
): EvidenceSeal {
  const found = new Map(messages.map((message) => [message.address, message]));
  const visited = new Set<string>();
  const nodes: EvidenceSeal['nodes'] = [];
  function visit(address: string) {
    if (visited.has(address)) return;
    visited.add(address);
    const message = found.get(address);
    if (message) {
      nodes.push({ address, sha256: digest(content(message)), kind: 'message' });
      for (const reference of message.references) visit(reference);
    } else if (resources.has(address))
      nodes.push({ address, sha256: digest(resources.get(address)!), kind: 'resource' });
    else throw Error('Unresolvable evidence address ' + address);
  }
  for (const root of roots) visit(root);
  return { roots: [...roots], nodes };
}
export function verifyEvidence(
  seal: EvidenceSeal,
  messages: readonly Message[],
  resources: ReadonlyMap<string, string>,
) {
  const found = new Map(messages.map((message) => [message.address, message]));
  const missing: string[] = [],
    changed: string[] = [];
  for (const node of seal.nodes) {
    const message = found.get(node.address);
    const value = node.kind === 'message' ? message && content(message) : resources.get(node.address);
    if (value === undefined) missing.push(node.address);
    else if (digest(value) !== node.sha256) changed.push(node.address);
  }
  return { checked: seal.nodes.length, missing, changed };
}
