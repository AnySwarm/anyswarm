import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, validPath } from '../git/hook.js';
import { sha256 } from '../route.js';
import { materialize } from './objects.js';
import { expect } from './types.js';

export interface Ablation {
  /** One-based inclusive source range in the receiving commit. */
  path: string;
  first: number;
  last: number;
}

/** Remove only surviving peer-authored source lines in an independent temporary copy.
 * No replacement source is accepted from the operator. The recipient's own edit stays in place. */
export async function withoutPeer(repository: string, basis: string, contribution: string, range: Ablation, directory: string) {
  const { path, first, last } = range;
  const oid = /^[a-f0-9]{40}$/;
  expect(oid.test(basis) && oid.test(contribution) && basis !== contribution &&
    validPath(path) && path.startsWith('solution/') && !['solution/compile.sh', 'solution/executable'].includes(path),
    'Choose a delivered source file and two distinct commits');
  expect(Number.isSafeInteger(first) && Number.isSafeInteger(last) && first > 0 && last >= first && last - first < 64,
    'Choose up to 64 consecutive source lines');
  const lines = git(repository, 'blame', '--root', '--line-porcelain', '-L', first + ',' + last,
    contribution, '--', path);
  const origins = [...lines.matchAll(/^([a-f0-9]{40}) [0-9]+ ([0-9]+)(?: [0-9]+)?$/gm)];
  expect(origins.length === last - first + 1 && origins.every(([_, commit, number], index) =>
    commit === basis && Number(number) === first + index), 'Ablation is not wholly attributable to the fetched peer');
  await materialize(repository, contribution, directory);
  const file = join(directory, path);
  const original = await readFile(file);
  const content = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(original);
  const parts = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const removed = parts.splice(first - 1, last - first + 1).join('');
  expect(removed.trim().length > 0 && !content.includes('\0'), 'Ablation must remove actual text');
  await writeFile(file, parts.join(''));
  return { source: join(directory, 'solution'), removed: sha256(removed) };
}

type Observation = { exit?: number; truncated?: boolean; timeout?: boolean; stdoutBase64?: string };
type Probe = { kind: string; verified: boolean; resourcesReleased: boolean; reference: Observation;
  before: { build: { built: boolean }; observation: Observation; matches: boolean };
  after: { build: { built: boolean }; observation: Observation; matches: boolean; sourceSha256: string } };

/** No build, crash, timeout, unverified cleanup or failed reference can establish functional reuse. */
export function demonstratedChange(result: Probe, targeted = false) {
  const actual = result.before.observation;
  expect(result.kind === 'adoption-probe' && result.verified && result.resourcesReleased &&
    result.reference.exit === 0 && result.before.build.built && result.after.build.built &&
    actual && Number.isInteger(actual.exit) && actual.exit! >= 0 && !actual.timeout && !actual.truncated &&
    result.before.matches === false && result.after.matches === true, 'No demonstrated functional change');
  if (targeted) expect(actual.exit === 0 && typeof actual.stdoutBase64 === 'string' &&
    actual.stdoutBase64 !== result.after.observation.stdoutBase64, 'Peer removal must change output without breaking execution');
  return result.after.sourceSha256;
}
