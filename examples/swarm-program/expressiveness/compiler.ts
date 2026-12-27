import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { defineSwarm, type Agent } from '@anyswarm/core/build';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { inspect, limits, request, requireThat } from './common.js';

const execute = promisify(execFile);
const environment = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
async function git(cwd: string, ...args: string[]) {
  return (await execute('git', ['-c', 'protocol.file.allow=always', ...args], {
    cwd, env: environment, timeout: 10_000, maxBuffer: 128 * 1024,
  })).stdout.trim();
}
export const compilerTasks = ['parser', 'lexer', 'codegen'] as const;
const tasks = compilerTasks;
type CompilerTask = (typeof tasks)[number];

// These are original, deliberately small fixture implementations. Real members author their own modules.
export const compilerSources: Record<CompilerTask, string> = {
  lexer: `export function lex(source) {
  if (typeof source !== 'string' || !source.trim()) throw Error('input');
  const out=[]; let i=0;
  while(i<source.length) {
    if (/\\s/.test(source[i])) {i++;continue;}
    const number=/^\\d+/.exec(source.slice(i));
    if(number) {const n=Number(number[0]); if(!Number.isSafeInteger(n)) throw Error('integer'); out.push(n);i+=number[0].length;continue;}
    if ('+-*/()'.includes(source[i])) {out.push(source[i++]);continue;}
    throw Error('token');
  }
  return out;
}\n`,
  parser: `export function parse(tokens) {
  let i=0;
  const atom=()=>{const t=tokens[i++];if(typeof t==='number')return {type:'integer',value:t};
    if(t==='('){const n=expr();if(tokens[i++]!==')')throw Error('close');return n;} throw Error('atom');};
  const term=()=>{let n=atom();while(tokens[i]==='*'||tokens[i]==='/'){const op=tokens[i++];n={type:'binary',op,left:n,right:atom()};}return n;};
  const expr=()=>{let n=term();while(tokens[i]==='+'||tokens[i]==='-'){const op=tokens[i++];n={type:'binary',op,left:n,right:term()};}return n;};
  const n=expr();if(i!==tokens.length)throw Error('trailing');return n;
}\n`,
  codegen: `export function generate(ast) {
  if (!ast||typeof ast!=='object')throw Error('tree');
  if(ast.type==='integer'&&Number.isSafeInteger(ast.value))return ['PUSH '+ast.value];
  if(ast.type==='binary'&&['+','-','*','/'].includes(ast.op))return [...generate(ast.left),...generate(ast.right),({'+':'ADD','-':'SUB','*':'MUL','/':'DIV'})[ast.op]];
  throw Error('tree');
}\n`,
};

export type CompilerEvent = { kind: 'attempt' | 'rejected' | 'claimed' | 'published' | 'integrated';
  actor: string; task: CompilerTask; commit: string };

export function verifyCompilerHistory(events: readonly CompilerEvent[]) {
  for (const task of tasks) {
    const claims = events.filter(e => e.kind === 'claimed' && e.task === task);
    const published = events.filter(e => e.kind === 'published' && e.task === task);
    requireThat(claims.length === 1 && published.length === 1 && claims[0].actor === published[0].actor,
      'Incorrect task holder');
    requireThat(events.indexOf(claims[0]) < events.indexOf(published[0]), 'Publication preceded claim');
  }
  requireThat(new Set(events.filter(e => e.kind === 'published').map(e => e.actor)).size === 3,
    'Modules require three contributors');
  requireThat(events.filter(e => e.kind === 'rejected' && e.task === 'parser').length >= 2,
    'Missing initial Git contention');
}

export const compilerValidCases: readonly [string, readonly string[]][] = [
    ['1', ['PUSH 1']], ['1+2', ['PUSH 1', 'PUSH 2', 'ADD']],
    ['2*3+4', ['PUSH 2', 'PUSH 3', 'MUL', 'PUSH 4', 'ADD']],
    ['1+2*3', ['PUSH 1', 'PUSH 2', 'PUSH 3', 'MUL', 'ADD']],
    ['(1+2)*3', ['PUSH 1', 'PUSH 2', 'ADD', 'PUSH 3', 'MUL']],
    ['8-3-1', ['PUSH 8', 'PUSH 3', 'SUB', 'PUSH 1', 'SUB']],
    ['12 / (2+1)', ['PUSH 12', 'PUSH 2', 'PUSH 1', 'ADD', 'DIV']],
    ['((42))', ['PUSH 42']],
  ];

export const compilerInvalidCases = ['', ' ', '1.5', 'a', '1+', '*2', '(1+2', '1+2)', '1 2', '1//2'] as const;

/** Independent fixed 8 + 10 + 1 checks for the reconstructed compiler fixture. */
export async function checkCompiler(directory: string): Promise<number> {
  const module = await import(pathToFileURL(join(directory, 'compile.mjs')).href);
  for (const [input, output] of compilerValidCases)
    requireThat(JSON.stringify(module.compile(input)) === JSON.stringify(output), 'Invalid opcode sequence for ' + input);
  for (const input of compilerInvalidCases) {
    let rejected = false;
    try { module.compile(input); } catch { rejected = true; }
    requireThat(rejected, 'Accepted invalid expression ' + input);
  }
  let rejected = false;
  try { module.generate({ type: 'binary', op: '%', left: { type: 'integer', value: 1 }, right: null }); }
  catch { rejected = true; }
  requireThat(rejected, 'Accepted invalid AST');
  return 19;
}

export const compilerScaffold = "import {lex} from './lexer.mjs';\nimport {parse} from './parser.mjs';\nimport {generate} from './codegen.mjs';\nexport {generate};\nexport const compile=source=>generate(parse(lex(source)));\n";

export const compilerTeamInstructions = `Implement an integer expression compiler together.
There are three independent modules to choose from. Nobody is assigned a module.
Read current_tasks before selecting a task. Claim by creating current_tasks/TASK.json,
committing and pushing with an ordinary non-forced push. A rejected push means the
remote advanced. Fetch, reset your clean task branch to the new remote head, inspect
existing locks and completed modules, then select a task yourself.
Use parser, lexer and codegen as task names. A successful lock stores your run identity.
Implement only the module you hold, validate it, then publish its source and delete
your own lock in the same commit. Preserve all peer commits. Never force push.

Public interfaces are fixed.
lexer.mjs exports lex(source), returning integers and single-character operator tokens.
Whitespace is ignored. Only nonnegative safe integers, + - * / and parentheses are
valid tokens. Reject empty input, fractional numbers and all other characters.
parser.mjs exports parse(tokens), returning {type:'integer',value} or
{type:'binary',op,left,right}. Multiplication and division precede addition and
subtraction. Operators of the same precedence associate left. Unary operators are
not supported. Require a complete expression and balanced parentheses.
codegen.mjs exports generate(ast), returning an array of string instructions.
An integer is 'PUSH N'. Binary operators produce left instructions, right instructions,
then ADD, SUB, MUL or DIV. Reject malformed ASTs or unsupported operators.
compile.mjs is provided and composes these interfaces. Keep it unchanged.
Read peer implementations after integration. Leave no task lock behind.
`;

/** Standalone Node checker. Place it only in the independent evaluation workspace. */
export const compilerCheckerSource = `import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const module=await import(pathToFileURL(resolve(process.argv[2]??'.','compile.mjs')).href);
for(const [input,output] of ${JSON.stringify(compilerValidCases)})assert.deepEqual(module.compile(input),output);
for(const input of ${JSON.stringify(compilerInvalidCases)})assert.throws(()=>module.compile(input));
assert.throws(()=>module.generate({type:'binary',op:'%',left:{type:'integer',value:1},right:null}));
console.log(JSON.stringify({checked:19,valid:8,invalid:10,invalidAst:1}));
`;

/** All three scripts select from the same priority list and first push from the same Git head. */
export async function runCompiler() {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-compiler-'));
  const events: CompilerEvent[] = [];
  const members: Agent[] = [];
  let checked = 0;
  try {
    const remote = join(root, 'remote.git');
    await git(root, 'init', '--bare', '--initial-branch=main', remote);
    const seed = join(root, 'seed');
    await git(root, 'clone', remote, seed);
    await git(seed, 'config', 'user.name', 'Fixture');
    await git(seed, 'config', 'user.email', 'fixture@example.invalid');
    await mkdir(join(seed, 'current_tasks'));
    await writeFile(join(seed, 'current_tasks', '.gitkeep'), '');
    await writeFile(join(seed, 'TEAM.md'), compilerTeamInstructions);
    await writeFile(join(seed, 'compile.mjs'), compilerScaffold);
    await git(seed, 'add', '.');
    await git(seed, 'commit', '-m', 'Define compiler interfaces');
    await git(seed, 'push', 'origin', 'main');
    const clones = await Promise.all(tasks.map(async (_task, i) => {
      const cwd = join(root, 'peer-' + i);
      await git(root, 'clone', remote, cwd);
      await git(cwd, 'config', 'user.name', 'Peer ' + i);
      await git(cwd, 'config', 'user.email', 'peer-' + i + '@example.invalid');
      return cwd;
    }));
    const first = Promise.withResolvers<void>();
    const allClaimed = Promise.withResolvers<void>();
    const allPublished = Promise.withResolvers<void>();
    let firstReady = 0;
    let claimed = 0;
    let published = 0;
    const host = createHost({ profiles: { peer: { provider: localProvider(), executor: scriptExecutor(async port => {
      const i = members.findIndex(a => a.id === port.self.id);
      const cwd = clones[i];
      const sync = async () => {
        await git(cwd, 'fetch', 'origin', 'main');
        await git(cwd, 'reset', '--hard', 'origin/main');
      };
      let task: CompilerTask | undefined;
      for (let attempt = 0; attempt < 20; attempt++) {
        if (attempt) await sync();
        const files = new Set(await readdir(cwd));
        const locks = new Set(await readdir(join(cwd, 'current_tasks')));
        const selected = tasks.find(t => !files.has(t + '.mjs') && !locks.has(t + '.json'));
        requireThat(selected, 'No unclaimed module');
        task = selected;
        await writeFile(join(cwd, 'current_tasks', task + '.json'), JSON.stringify({ actor: port.self.id, task }));
        await git(cwd, 'add', '.');
        await git(cwd, 'commit', '-m', 'Claim ' + task);
        const commit = await git(cwd, 'rev-parse', 'HEAD');
        events.push({ kind: 'attempt', actor: port.self.id, task, commit });
        if (!attempt) { if (++firstReady === 3) first.resolve(); await first.promise; }
        try {
          await git(cwd, 'push', 'origin', 'HEAD:main');
          events.push({ kind: 'claimed', actor: port.self.id, task, commit });
          break;
        } catch {
          events.push({ kind: 'rejected', actor: port.self.id, task, commit });
          task = undefined;
        }
      }
      requireThat(task, 'Failed to claim a module');
      if (++claimed === 3) allClaimed.resolve();
      await allClaimed.promise;
      let sent = false;
      for (let attempt = 0; attempt < 20 && !sent; attempt++) {
        await sync();
        const lock = JSON.parse(await readFile(join(cwd, 'current_tasks', task + '.json'), 'utf8'));
        requireThat(lock.actor === port.self.id, 'Wrong task holder');
        await writeFile(join(cwd, task + '.mjs'), compilerSources[task]);
        await rm(join(cwd, 'current_tasks', task + '.json'));
        await git(cwd, 'add', '.');
        await git(cwd, 'commit', '-m', 'Implement ' + task);
        try {
          await git(cwd, 'push', 'origin', 'HEAD:main');
          sent = true;
          events.push({ kind: 'published', actor: port.self.id, task, commit: await git(cwd, 'rev-parse', 'HEAD') });
        } catch { /* The next fetch preserves the competing publication before retrying. */ }
      }
      requireThat(sent, 'Module publication did not converge');
      if (++published === 3) allPublished.resolve();
      await allPublished.promise;
      await sync();
      requireThat(await checkCompiler(cwd) === 19, 'Integration failed');
      events.push({ kind: 'integrated', actor: port.self.id, task, commit: await git(cwd, 'rev-parse', 'HEAD') });
    }) } } });
    const program = defineSwarm<null>({
      name: 'git-compiler',
      async setup(s) {
        for (let i = 0; i < 3; i++) {
          const a = await s.spawn({ name: 'peer-' + i, profile: 'peer' }, request('peer-' + i));
          members.push(a);
          await s.activate(a, 'Read TEAM.md and choose a task', request('start-' + i));
        }
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        let settled = 0;
        for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (fact.kind === 'activation.failed') throw Error('Compiler member failed');
          if (fact.kind === 'activation.settled' && ++settled === 3) {
            checked = await checkCompiler(clones[0]);
            requireThat((await readdir(join(clones[0], 'current_tasks'))).every(p => p === '.gitkeep'), 'Residual task locks');
            return c.finish({ modules: 3, checks: checked }, request('done'));
          }
        }
      },
    });
    const handle = await host.start(program, null, { ...limits(3), turnMs: 15_000, deadlineMs: 30_000 }, request('compiler-run'));
    const result = await inspect(handle);
    verifyCompilerHistory(events);
    return { ...result, events, checked };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
