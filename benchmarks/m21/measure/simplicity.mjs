// Same physical/noncomment/formatted/compact definitions as reviewed count.mjs.
// This produces an inventory, never an automatic usability/functional verdict.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { options, files, sha, baselineRevision } from './common.mjs';
const arg = options(process.argv.slice(2));
for (const key of ['source', 'output', 'prettier']) assert.ok(arg[key], 'Required --' + key);
const root = resolve(arg.source), output = resolve(arg.output);
const require = createRequire(join(resolve(arg.prettier), 'package.json'));
const prettier = require('prettier'); assert.equal(prettier.version, '3.6.2');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
assert.equal(git('rev-parse', baselineRevision).trim(), baselineRevision);
const prefix = 'examples/swarm-program/expressiveness/';
const ids = { board: 'B', compiler: 'G', legion: 'L', agensh: 'A', scalemas: 'S', research: 'R', teams: 'T' };
const sharedPaths = ['benchmarks/expressiveness/route.ts', 'benchmarks/expressiveness/network.ts', 'benchmarks/fidelity/live/types.ts', 'benchmarks/expressiveness/images/', 'benchmarks/fidelity/images/', 'benchmarks/expressiveness/evaluation/'];
function classify(path) {
  if (path.startsWith('src/')) return { group: 'sdk', users: Object.values(ids) };
  if (sharedPaths.some(p => path === p || path.startsWith(p))) return { group: 'images/shared', users: Object.values(ids) };
  if (path.startsWith('benchmarks/fidelity/candidate/')) {
    const name = path.split('/')[3];
    return { group: /\/(launch|index)\./.test(path) ? 'entry' : 'deployment', users: ids[name] ? [ids[name]] : Object.values(ids) };
  }
  if (!path.startsWith(prefix)) return null;
  const rest = path.slice(prefix.length), base = rest.split('/').at(-1).replace(/\.[^.]*$/, '');
  const owner = rest.split('/').find(p => ids[p]) ?? (ids[base] ? base : null);
  const users = owner ? [ids[owner]] : Object.values(ids);
  let group = 'shared';
  if (owner) {
    group = ['program', 'autonomous', 'loop', 'team', owner].includes(base) ? 'program' : 'rules';
    if (['control', 'task', 'store', 'history', 'evidence'].includes(base)) group = 'rules';
    if (['instructions', 'native-worker', 'profiles', 'native-home'].includes(base)) group = 'agent';
    if (['board', 'notices', 'delivery', 'mattermost', 'medium'].includes(base)) group = 'medium';
    if (['platform', 'repository', 'workspace'].includes(base)) group = 'identities/workspace';
    if (['system', 'local', 'live'].includes(base)) group = 'composition';
    if (rest.startsWith('live/')) group = 'composition';
  }
  if (base === 'index') group = 'entry';
  return { group, users };
}
const accepted = p => /\.(ts|mjs|js|py|json|sh)$/.test(p) || p.endsWith('/Dockerfile');
const lines = text => text.replace(/\n$/, '').split('\n');
const useful = text => lines(text).filter(line => line.trim() && !/^\s*(?:\/\/|\/\*|\*|#(?:\s|!))/.test(line));
const beforeNames = git('ls-tree', '-r', '--name-only', baselineRevision).trim().split('\n').filter(p => accepted(p) && classify(p));
async function inventory(directory) {
const afterNames = [];
for (const scope of ['src', prefix.slice(0, -1), 'benchmarks/fidelity/candidate', ...sharedPaths]) {
  const path = scope.replace(/\/$/, '');
  try {
    const info = await stat(join(directory, path));
    const names = info.isDirectory() ? (await files(join(directory, path))).map(name => path + '/' + name) : [path];
    afterNames.push(...names.filter(p => accepted(p) && classify(p)));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
return [...new Set(afterNames)];
}
const afterNames=await inventory(root);
async function count(side, names, directory=root) {
  const rows = [];
  for (const path of names.sort()) {
    const raw = side === 'original' ? git('show', baselineRevision + ':' + path) : await readFile(join(directory, path), 'utf8');
    const formatted = /\.(ts|mjs|js)$/.test(path) ? await prettier.format(raw, { parser: path.endsWith('.ts') ? 'typescript' : 'babel', singleQuote: true, printWidth: 110 }) : raw;
    const identity = classify(path);
    // The reviewed Agensh counter splits these three methods into their owning layers.
    const parts = [{ ...identity, part: 'all', raw, formatted }];
    if (path === prefix + 'reference/agensh/system.ts') {
      const split = t => {
        const a = t.indexOf('  attached(): '), b = t.indexOf('  environment(base:'), c = t.indexOf('  async close(');
        if (!(a > 0 && a < b && b < c)) return null;
        return [t.slice(0, a) + t.slice(c), t.slice(a, b), t.slice(b, c)];
      };
      const x = split(raw), y = split(formatted);
      if (x && y) {
        parts.length = 0;
        for (const [i, group] of ['composition', 'medium', 'agent'].entries()) parts.push({ users: identity.users, group, part: ['rest', 'attached', 'environment + tools'][i], raw: x[i], formatted: y[i] });
        assert.equal(useful(formatted).length, y.reduce((sum, part) => sum + useful(part).length, 0));
      }
    }
    for (const part of parts) rows.push({ path, group: part.group, users: part.users, part: part.part, sha256: sha(raw), physical: lines(part.raw).length, sloc: useful(part.formatted).length, chars: useful(part.formatted).join('').replace(/\s/g, '').length });
  }
  const sum = selected => selected.reduce((a, row) => ({ physical: a.physical + row.physical, sloc: a.sloc + row.sloc, chars: a.chars + row.chars }), { physical: 0, sloc: 0, chars: 0 });
  const programs = Object.values(ids).map(id => ({ id, application: sum(rows.filter(row => row.users.length === 1 && row.users[0] === id)), layers: Object.fromEntries([...new Set(rows.map(row => row.group))].filter(g => g !== 'sdk').map(group => [group, sum(rows.filter(row => row.users.length === 1 && row.users[0] === id && row.group === group))])) }));
  return { rows, programs, sharedOnce: sum(rows.filter(row => row.users.length > 1 && row.group !== 'sdk')), sdkOnce: sum(rows.filter(row => row.group === 'sdk')), totalOnce: sum(rows) };
}
await mkdir(output, { recursive: false, mode: 0o700 });
const original = await count('original', beforeNames), migrated = await count('migrated', afterNames);
// A separate hand-written equally guaranteed implementation must be supplied; copying the
// original would conceal newly added guarantees. No unavailable direct column is fabricated.
let direct = { status: 'NOT_PROVIDED', reason: 'Need reviewed same-guarantee source root or explicit per-program unchanged-behavior decision' };
if (arg.handwritten) {
  const directory=resolve(arg.handwritten);
  const evidence=await count('handwritten', await inventory(directory),directory);
  const originalSDK=original.rows.filter(r=>r.group==='sdk').map(r=>[r.path,r.sha256]);
  assert.deepEqual(evidence.rows.filter(r=>r.group==='sdk').map(r=>[r.path,r.sha256]),originalSDK,'Manual comparison must use the unchanged SDK');
  direct={status:'SOURCE_COUNT_REQUIRES_BEHAVIORAL_REVIEW',evidence};
} else if (arg.direct) {
  const directRoot = resolve(arg.direct);
  const inventory = await readFile(join(directRoot, 'counts.json'), 'utf8');
  direct = { status: 'EXTERNAL_REVIEW_REQUIRED', sha256: sha(inventory), evidence: JSON.parse(inventory) };
}
const audit = Object.values(ids).map(id => ({ id, status: 'REQUIRES_FUNCTIONAL_REVIEW', duplicateToolDeclarations: null, applicationControlState: null, requiredSDKConcepts: null, publicAPIDependencies: null, excludedInputsAndFixedPrompts: [], addedDeclarationsAdaptersHelpersConfigBootstrap: [], remainingHandwrittenResponsibilities: [], sharedUsersReviewed: false, sameGuaranteeEvidence: null, independentConsumerTrial: null, fourUserChanges: null }));
await writeFile(join(output, 'counts.json'), JSON.stringify({ schema: 1, issue: 417, baselineRevision, candidateSourceRevision: git('rev-parse', 'HEAD').trim(), candidateSourceDirty: !!git('status', '--porcelain').trim(), prettier: prettier.version, original, direct, migrated, sdkDelta: Object.fromEntries(['physical', 'sloc', 'chars'].map(key => [key, migrated.sdkOnce[key] - original.sdkOnce[key]])), classification: 'Whole-file conservative inventory; review layer boundaries and excluded fixed prompts before final totals. Shared users are conservative and require import/function audit.' }, null, 2));
await writeFile(join(output, 'functional-audit.json'), JSON.stringify(audit, null, 2));
