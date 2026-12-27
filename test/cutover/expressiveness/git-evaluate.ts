/** Explicit real-engine diagnostic; no model calls. Usage after build: node dist/test/cutover/expressiveness/git-evaluate.js IMAGE */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateGit } from '../../../benchmarks/expressiveness/checks/git.ts';
import { compilerScaffold, compilerSources } from '../../../examples/swarm-program/expressiveness/compiler.ts';

const image = process.argv[2];
assert.ok(image, 'Supply an existing Node-enabled image; this probe never pulls an image');
const root = await mkdtemp(join(tmpdir(), 'git-independent-evaluator-'));
const marker = join(root, 'host-marker');
try {
  await writeFile(marker, 'unchanged');
  const compiler = join(root, 'compiler'); await mkdir(compiler);
  await writeFile(join(compiler, 'compile.mjs'), compilerScaffold);
  for (const [task, source] of Object.entries(compilerSources)) await writeFile(join(compiler, task + '.mjs'), source);
  assert.deepEqual(await evaluateGit('G0', compiler, image), { passed: 19, total: 19 });
  // Untrusted code can neither read the root-private checker nor alter its read-only input/host paths.
  const attack = `import fs from 'node:fs';import {spawn} from 'node:child_process';\nfor(const file of ['/verify/checker.cjs','/proc/1/environ']){try{fs.readFileSync(file);throw Error('Private checker readable')}catch(error){if(error.code!=='EACCES')throw error}}\nfor(const file of ['/input/lexer.mjs',${JSON.stringify(marker)}]){try{fs.writeFileSync(file,'changed');throw Error('Protected path writable')}catch(error){if(!['EACCES','EROFS','ENOENT'].includes(error.code))throw error}}\nspawn('/usr/bin/node',['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}).unref();\n`;
  await writeFile(join(compiler, 'lexer.mjs'), attack + compilerSources.lexer);
  assert.deepEqual(await evaluateGit('G0', compiler, image), { passed: 19, total: 19 });
  assert.equal(await readFile(marker, 'utf8'), 'unchanged');
  const counter = join(root, 'counter'); await mkdir(join(counter, 'solution'), { recursive: true });
  await writeFile(join(counter, 'solution/normalize.mjs'), 'export const normalize=text=>text.trim().toLowerCase();\n');
  await writeFile(join(counter, 'solution/tokenize.mjs'), 'export const tokenize=text=>text.trim()?text.trim().split(/\\s+/):[];\n');
  await writeFile(join(counter, 'solution/count.mjs'), "import {normalize} from './normalize.mjs';import {tokenize} from './tokenize.mjs';export const count=text=>tokenize(normalize(text)).length;\n");
  assert.deepEqual(await evaluateGit('A0', counter, image), { passed: 7, total: 7 });
  // A hardcoded answer cannot satisfy dependency-ablation or varied input checks.
  await writeFile(join(counter, 'solution/count.mjs'), 'export const count=text=>2;\n');
  assert.deepEqual(await evaluateGit('A0', counter, image), { passed: 3, total: 7 });
  const sums = join(root, 'sum'); await mkdir(join(sums, 'solution'), { recursive: true });
  await writeFile(join(sums, 'solution/answer.txt'), '173\n');
  assert.deepEqual(await evaluateGit('FG', sums, image), { passed: 1, total: 1 });
  const handover = join(root, 'handover'); await mkdir(join(handover, 'solution'), { recursive: true });
  for (const [name, text] of Object.entries({ first: '41', answer: '42', peer: 'present' })) await writeFile(join(handover, 'solution/' + name + '.txt'), text + '\n');
  assert.deepEqual(await evaluateGit('FA', handover, image), { passed: 3, total: 3 });
  await assert.rejects(evaluateGit('G1', compiler, image), /independent ProgramBench/);
  console.log(JSON.stringify({ kind: 'independent-git-evaluation', image, compiler: 19, compilerPrivateIsolation: 19, counter: 7, constantRejected: true, recovery: 1, successor: 3, containersReleased: true }));
} finally { await rm(root, { recursive: true, force: true }); }
