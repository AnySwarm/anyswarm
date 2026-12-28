// Offline evidence inventory. Syntax discovers review units; only a supplied
// reviewed ledger may establish functional equivalence or reuse a direct count.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve, posix } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { options, sha, baselineRevision } from './common.mjs';

const arg = options(process.argv.slice(2));
assert.ok(arg.source && arg.output, 'Required --source and --output');
const root = resolve(arg.source), output = resolve(arg.output);
const require = createRequire(join(resolve(arg.parser ?? root), 'package.json'));
const ts = require('typescript');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
assert.equal(git('rev-parse', baselineRevision).trim(), baselineRevision);
const prefix = 'examples/swarm-program/expressiveness/';
const entries = {
  B: ['board.ts'], G: ['reference/compiler/program.ts'], L: ['reference/legion/team.ts'],
  A: ['reference/agensh/program.ts', 'reference/agensh/autonomous.ts', 'reference/agensh/system.ts'],
  S: ['reference/scalemas/program.ts'],
  R: ['reference/research/program.ts', 'reference/research/live.ts'],
  T: ['reference/teams/program.ts', 'reference/teams/live.ts'],
};
const ledger = arg.ledger ? JSON.parse(await readFile(resolve(arg.ledger), 'utf8')) : { files: {} };
const counts = arg.counts ? JSON.parse(await readFile(resolve(arg.counts), 'utf8')) : null;
if (counts) assert.equal(counts.baselineRevision, baselineRevision);
const cache = new Map();
async function source(path, side) {
  const key = side + ':' + path;
  if (!cache.has(key)) {
    try { cache.set(key, side === 'before' ? git('show', baselineRevision + ':' + path) : await readFile(join(root, path), 'utf8')); }
    catch (error) { if (side === 'before' || error.code === 'ENOENT') cache.set(key, null); else throw error; }
  }
  return cache.get(key);
}
function inspect(path, text) {
  if (text === null) return null;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const functions = [], imports = [];
  function visit(node, parents = []) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const target = node.moduleSpecifier;
      if (target && ts.isStringLiteral(target)) imports.push(target.text);
    }
    const callable = ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);
    let name = node.name?.getText(file);
    if (callable && !name && ts.isVariableDeclaration(node.parent)) name = node.parent.name.getText(file);
    if (callable && !name && ts.isPropertyAssignment(node.parent)) name = node.parent.name.getText(file);
    if (callable) {
      const start = node.getStart(file), end = node.end;
      functions.push({ name: [...parents, name ?? '<anonymous>'].join('.'),
        startLine: file.getLineAndCharacterOfPosition(start).line + 1,
        endLine: file.getLineAndCharacterOfPosition(end).line + 1,
        sha256: sha(text.slice(start, end)), functionalReview: 'REQUIRED' });
    }
    const next = (ts.isClassDeclaration(node) || callable) && name ? [...parents, name] : parents;
    ts.forEachChild(node, child => visit(child, next));
  }
  visit(file);
  return { sha256: sha(text), functions, imports: [...new Set(imports)] };
}
const files = new Map();
async function trace(path, user, side, seen = new Set()) {
  const key = side + ':' + path;
  if (seen.has(key)) return;
  seen.add(key);
  const text = await source(path, side);
  if (text === null) return;
  let row = files.get(path);
  if (!row) { row = { path, users: new Set(), before: null, after: null }; files.set(path, row); }
  row.users.add(user);
  row[side] ??= inspect(path, text);
  for (const spec of row[side].imports) if (spec.startsWith('.')) {
    const target = posix.normalize(posix.join(posix.dirname(path), spec)).replace(/\.js$/, '.ts');
    if (target.startsWith(prefix)) await trace(target, user, side, seen);
  }
}
for (const [id, paths] of Object.entries(entries)) for (const path of paths)
  for (const side of ['before', 'after']) await trace(prefix + path, id, side);
const rows = [...files.values()].sort((a, b) => a.path.localeCompare(b.path)).map(row => {
  const review = ledger.files?.[row.path] ?? null;
  let direct = { status: 'NOT_REVIEWED', counts: null };
  if (review?.direct?.kind === 'baseline-equivalent') {
    assert.ok(review.direct.reason?.trim() && review.direct.evidence?.length && review.direct.reviewed === true,
      'Baseline reuse requires a reviewed same-guarantee rationale and evidence: ' + row.path);
    assert.equal(review.beforeSha256, row.before?.sha256, 'Stale baseline review: ' + row.path);
    assert.equal(review.afterSha256, row.after?.sha256, 'Stale candidate review: ' + row.path);
    const original = counts?.original.rows.filter(item => item.path === row.path);
    direct = { status: original?.length ? 'REVIEWED_BASELINE_REUSE' : 'REVIEWED_AWAITING_COUNTS', counts: original ?? null };
  }
  return { ...row, users: [...row.users].sort(), byteIdentical: row.before?.sha256 === row.after?.sha256,
    review, direct };
});
await mkdir(output, { recursive: false, mode: 0o700 });
await writeFile(join(output, 'functional-inventory.json'), JSON.stringify({ schema: 1, issue: 417,
  baselineRevision, candidateRevision: git('rev-parse', 'HEAD').trim(),
  candidateDirty: !!git('status', '--porcelain').trim(), typescript: ts.version, rows,
  limitations: ['Syntax identifies review units and static local import users only; it cannot prove behavior.',
    'Do not sum per-program shared rows; each path is stored once with its users.',
    'Prompts, fixtures, bootstrap, deployment and SDK costs require the separate complete simplicity inventory.',
    'A direct baseline count requires reviewed identical guarantees, pinned source hashes and evidence.',
    'Runtime tools, native transport, cleanup, user changes and independent consumer trials remain separate acceptance evidence.'],
}, null, 2));
