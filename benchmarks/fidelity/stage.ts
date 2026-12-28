import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileDigest, identity, root, save, requireValue } from './model.ts';

const exec = promisify(execFile);
export type Installation = {
  archive: string;
  inventory: string;
  candidate: string;
  sources: string;
  clean: boolean;
  node: string;
  runtime: string;
  examples: string;
};
export async function inventory(directory: string) {
  const files: Record<string, string> = {};
  for (const item of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const file = join(item.parentPath, item.name);
    files[relative(directory, file)] = await fileDigest(file);
  }
  return identity(files);
}

/** Parse literal imports in actual shipped JavaScript. Text inside task briefs,
 * fixtures, templates and generated snippets is not a dependency. Runtime
 * resolution is independently guarded in the child for computed imports. */
async function dependencies(examples: string) {
  const sources = [...(await readdir(examples, { recursive: true }))].filter((n) => n.endsWith('.js')).sort();
  const code = String.raw`
    import { SourceTextModule } from 'node:vm';
    import { readFileSync } from 'node:fs';
    const sources=JSON.parse(process.argv[1]);
    const entries=sources.map(file=>{
      const source=new SourceTextModule(readFileSync(file,'utf8'));
      return [file,source.moduleRequests.map(request=>request.specifier)];
    });
    console.log(JSON.stringify(entries));
  `;
  const { stdout } = await exec(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', code, JSON.stringify(sources)],
    { cwd: examples, timeout: 15_000 },
  );
  const imports = new Set<string>();
  for (const [path, dependencies] of JSON.parse(stdout) as [string, string[]][]) {
    for (const spec of dependencies) {
      if (spec.startsWith('.')) {
        requireValue(resolve(examples, path, '..', spec).startsWith(examples + '/'), 'Non-public relative import');
      } else if (!spec.startsWith('node:')) imports.add(spec);
    }
  }
  return { imports: [...imports].sort(), sources };
}

/** No repository self-reference, install scripts, published SDK or package registry. */
export async function stage(archive: string) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'anyswarm-fidelity-')));
  try {
    const path = relative(root, base);
    requireValue(
      path.startsWith('..') || isAbsolute(path),
      'Use an OS temporary directory outside the repository',
    );
    const pkg = join(base, 'sdk.tgz');
    await copyFile(await realpath(archive), pkg);
    const hash = await fileDigest(pkg);
    if (process.env.ANYSWARM_TEST_PACKAGE_SHA256)
      requireValue(hash === process.env.ANYSWARM_TEST_PACKAGE_SHA256, 'CI candidate mismatch');
    await save(join(base, 'package.json'), { private: true, type: 'module' });
    const home = join(base, 'private');
    await mkdir(home);
    await exec('npm', ['install', './sdk.tgz', '--ignore-scripts', '--no-fund', '--no-audit', '--offline'], {
      cwd: base,
      timeout: 60_000,
      env: { HOME: home, PATH: process.env.PATH, npm_config_cache: join(home, 'cache') },
    });
    await rm(home, { recursive: true });
    const installed = join(base, 'node_modules/@anyswarm/core/dist');
    const sdk = JSON.parse(await readFile(join(installed, '../package.json'), 'utf8'));
    requireValue(
      sdk.name === '@anyswarm/core' && !Object.keys(sdk.dependencies ?? {}).length,
      'Invalid SDK archive',
    );
    const provenance = JSON.parse(await readFile(join(root, 'dist/scripts/build-provenance.json'), 'utf8'));
    const matchBuild = async (path: string) => {
      const actual = await inventory(join(installed, path));
      requireValue(actual === (await inventory(join(root, 'dist', path))), 'Archive and build differ at ' + path);
      return actual;
    };
    const runtime = await matchBuild('src');
    const examples = await matchBuild('examples/swarm-program');
    await save(
      join(base, 'module-specifiers.json'),
      await dependencies(join(installed, 'examples/swarm-program/expressiveness')),
    );
    const options = {
      recursive: true,
      filter: (file: string) => !file.endsWith('.d.ts') && !file.endsWith('.test.js'),
    };
    await cp(join(installed, 'examples/swarm-program'), join(base, 'examples/swarm-program'), options);
    await cp(
      join(root, 'dist/benchmarks/fidelity/candidate'),
      join(base, 'benchmarks/fidelity/candidate'),
      options,
    );
    await cp(join(root, 'dist/benchmarks/expressiveness'), join(base, 'benchmarks/expressiveness'), options);
    await cp(join(root, 'dist/benchmarks/fidelity/live'), join(base, 'benchmarks/fidelity/live'), options);
    const roundtrip = 'test/cutover/expressiveness/native-roundtrip.js';
    await mkdir(join(base, 'test/cutover/expressiveness'), { recursive: true });
    await copyFile(join(root, 'dist', roundtrip), join(base, roundtrip));
    const revision = (await exec('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    const status = (await exec('git', ['-C', root, 'status', '--porcelain'])).stdout.trim();
    const install: Installation = {
      archive: hash,
      runtime,
      examples,
      inventory: await inventory(base),
      candidate: revision,
      sources: provenance.commit,
      clean: !status && !provenance.dirty && provenance.commit === revision,
      node: process.version,
    };
    return { base, install };
  } catch (error) {
    await rm(base, { recursive: true, force: true });
    throw error;
  }
}
