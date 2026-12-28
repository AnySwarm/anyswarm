import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, copyFile } from 'node:fs/promises';
import { environment, interpreter } from './provision.ts';
import { referenceDriver, readLock } from './registry.ts';
import {
  stimulus,
  json,
  isObject,
  fileDigest,
  type Case,
  type Packet,
  type Sample,
  type Side,
  type Vector,
} from './model.ts';

// This process lives in an isolated consumer directory. SDK analysis and every
// candidate import must resolve there, including helpers loaded transitively.
const consumer = String.raw`
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const base=process.cwd()+'/';
const imports=new Set();
registerHooks({resolve(id,context,next){
  const result=next(id,context);
  if (!result.url.startsWith('node:')) {
    const file=fileURLToPath(result.url);
    if (!file.startsWith(base)) throw new Error('Import outside installed project');
    const parent=context.parentURL?.startsWith('file:')?fileURLToPath(context.parentURL):'';
    const sdk=base+'node_modules/@anyswarm/core/';
    if (!parent.startsWith(sdk)&&file.startsWith(sdk)&&!id.startsWith('@anyswarm/core'))
      throw new Error('Private runtime import');
    if (parent.startsWith(base+'examples/')&&!file.startsWith(base+'examples/')&&!file.startsWith(sdk))
      throw new Error('Example imported a verification module');
    if (id.startsWith('@anyswarm/core')) {
      if(!file.startsWith(base+'node_modules/@anyswarm/core/dist/')) throw new Error('Non-installed SDK');
      imports.add(id);
    }
  }
  return result;
}});
const packet=JSON.parse(readFileSync(0,'utf8'));
const app=await import(pathToFileURL(resolve(process.argv[1])).href);
const sample=await app.run(packet);
const {openRecord}=await import('@anyswarm/core/analysis');
const checks=(sample.records??[]).map(encoded=>openRecord(Buffer.from(encoded)).verify().verdict);
console.log(JSON.stringify({...sample,installation:{imports:[...imports].sort(),checks}}));
`;

const script = String.raw`
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const app=await import(pathToFileURL(process.argv[1]).href);
console.log(JSON.stringify(await app.run(JSON.parse(readFileSync(0,'utf8')))));
`;

export type Captured = Sample & { installation?: { imports: string[]; checks: string[] } };
export async function drive(
  side: Side,
  row: Case,
  vector: Vector,
  seed: string,
  variant: string,
  base?: string,
): Promise<Captured> {
  const work = await mkdtemp(join(tmpdir(), 'anyswarm-stimulus-'));
  const group = row.id[0];
  try {
    if (base && (row.id === 'L03' || row.id === 'L18')) {
      const reference = process.env.LEGION_REF;
      if (!reference)
        return { blocked: 'Provide the locked Team configuration via LEGION_REF', events: [], raw: { group } };
      const lock = await readLock();
      for (const name of ['team.md', 'team.yaml']) {
        const relative = 'experiments/programbench/' + name;
        await copyFile(join(reference, relative), join(work, name));
        if ((await fileDigest(join(work, name))) !== lock.upstream.L.files[relative])
          throw Error('Unexpected deployment configuration');
      }
    }
    const file = base ? join(base, 'benchmarks/fidelity/candidate', group + '.js') : referenceDriver(group);
    const python = file.endsWith('.py');
    const packet: Packet = { ...stimulus(row, vector, seed), work, variant };
    const cmd = python ? interpreter(group) : process.execPath;
    const args = python ? ['-B', file] : ['--input-type=module', '-e', base ? consumer : script, file];
    const result = await new Promise<Captured>((accept, reject) => {
      const proc = execFile(
        cmd,
        args,
        {
          cwd: base ?? work,
          timeout: 600_000,
          env: environment(work, side, vector.name),
          encoding: 'utf8',
          maxBuffer: 128 * 1024 * 1024,
        },
        (error, out, err) => {
          if (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT')
              return accept({ blocked: 'Driver runtime unavailable', raw: { code }, events: [] });
            return accept({
              inconclusive: 'Driver failed before returning complete observations',
              raw: { exit: error.code ?? null, signal: error.signal ?? null, error: err.slice(-8192) },
              events: [],
            });
          }
          try {
            const sample = JSON.parse(out);
            if (!isObject(sample) || !Array.isArray(sample.events) || !isObject(sample.raw))
              throw Error('Invalid driver response');
            accept(sample as Captured);
          } catch {
            reject(Error('Unreadable driver output ' + row.id + '/' + vector.name));
          }
        },
      );
      proc.stdin?.on('error', () => {}).end(json(packet));
    });
    return result;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
