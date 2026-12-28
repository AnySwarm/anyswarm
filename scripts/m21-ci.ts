// Run the public author tests against the same package installed by the fidelity gate.
import { execFile } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { stage } from '../benchmarks/fidelity/stage.ts';

const archive = process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE;
if (!archive || !/^[a-f0-9]{64}$/.test(process.env.ANYSWARM_TEST_PACKAGE_SHA256 ?? ''))
  throw Error('Supply the built package archive and its SHA-256. See benchmarks/m21/README.md.');
const { base, install } = await stage(archive);
try {
  const execute = promisify(execFile);
  const test = join(base, 'test');
  await mkdir(test, { recursive: true });
  const paths = ['author', 'board', 'compiler'].map((name) => 'test/m21-' + name + '.test.js');
  for (const path of paths) await copyFile(resolve('dist', path), join(base, path));
  const tsc = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')));
  await writeFile(
    join(base, 'consumer.ts'),
    `
    import { startSwarm, definePolicy, type Member } from '@anyswarm/core';
    import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
    const peer = { provider:localProvider(), executor:scriptExecutor(()=>{}) };
    const run=await startSwarm({ profiles:{peer}, timeout:'3s' },async s=>{
      const one:Member=await s.spawn({ name:'one',profile:'peer',prompt:null });
      const group:readonly Member[]=await s.spawn({ name:'many',profile:'peer',count:2 });
      // @ts-expect-error A batch returns a collection, even if count is one.
      const wrong:Member=await s.spawn({ name:'more',profile:'peer',count:1 });
      // @ts-expect-error Setup cannot close a Run.
      await s.finish(null);
    });
    // @ts-expect-error A hard timeout is required.
    await startSwarm({profiles:{peer}},async()=>{});
    await run.stop();
    definePolicy({name:'typed',async setup(){},async onEvent(s,event){
      if(event.kind==='settled')await s.stop(event.agent);
      // @ts-expect-error Open has no turn identity.
      if(event.kind==='open')await s.input(event.agent,'bad');
    }});
  `,
  );
  await execute(
    process.execPath,
    [
      tsc,
      '--strict',
      '--noEmit',
      '--module',
      'NodeNext',
      '--target',
      'ES2023',
      '--lib',
      'ES2024,DOM,DOM.Iterable',
      '--typeRoots',
      resolve('node_modules/@types'),
      '--types',
      'node',
      'consumer.ts',
    ],
    { cwd: base },
  );
  const { stdout } = await execute(process.execPath, ['--test', '--test-concurrency=1', ...paths], {
    cwd: base,
    timeout: 60000,
  });
  process.stdout.write(stdout);
  console.log(JSON.stringify({ archive: install.archive, programs: ['B', 'G'], modelRequests: 0 }));
} catch (error) {
  if (error && typeof error === 'object' && 'stdout' in error) console.error(error.stdout);
  throw error;
} finally {
  await rm(base, { recursive: true, force: true });
}
