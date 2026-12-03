import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { validateReleaseChannel } from './release-plan.mjs';

const execute = promisify(execFile);
const packageName = '@anyswarm/core';

// The optional registry is used by deterministic local-registry tests. The CLI
// and release workflow always verify the public npm registry.
export async function verifyNpmRelease({ archive, version, channel = 'latest', registry = 'https://registry.npmjs.org' }) {
  validateReleaseChannel(version, channel);
  const expected = await readFile(archive);
  const integrity = 'sha512-' + createHash('sha512').update(expected).digest('base64');
  const request = async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`npm verification download failed (${response.status})`);
    return response;
  };
  const metadata = await (await request(`${registry}/@anyswarm%2fcore?verify=${Date.now()}`)).json();
  const published = metadata.versions?.[version];
  if (metadata['dist-tags']?.[channel] !== version || published?.name !== packageName || published?.version !== version ||
      published?.dist?.integrity !== integrity || typeof published?.dist?.tarball !== 'string') {
    throw new Error('The public package identity, integrity or distribution tag does not match the candidate');
  }
  const downloaded = Buffer.from(await (await request(published.dist.tarball)).arrayBuffer());
  if (!downloaded.equals(expected)) throw new Error('The public npm tarball differs from the verified candidate');

  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-registry-verification-'));
  try {
    const consumer = join(directory, 'consumer');
    const prefix = join(directory, 'global');
    await mkdir(consumer);
    await writeFile(join(consumer, 'package.json'), '{"private":true,"type":"module"}\n');
    const userConfig = join(directory, 'user.npmrc'), globalConfig = join(directory, 'global.npmrc');
    await Promise.all([writeFile(userConfig, ''), writeFile(globalConfig, '')]);
    // Do not let a developer's scope registry, cache, loader or credentials turn
    // this into an install from another source or expose auth to child scripts.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^npm_config_/i.test(key) && !['NODE_PATH', 'NODE_OPTIONS', 'NODE_AUTH_TOKEN', 'NPM_TOKEN'].includes(key)));
    const install = async (target, global) => {
      await execute('npm', ['install', ...(global ? ['--global'] : ['--save-exact']), '--prefix', target,
        `${packageName}@${version}`, '--registry', registry, '--cache', join(directory, global ? 'global-cache' : 'consumer-cache'),
        '--userconfig', userConfig, '--globalconfig', globalConfig, '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: directory, env, timeout: 180_000, maxBuffer: 4 * 1024 ** 2 });
    };
    await install(consumer, false);
    await install(prefix, true);
    await execute(process.execPath, ['--input-type=module', '-e',
      "import {createSandbox,createHarnessSession} from '@anyswarm/core'; if(typeof createSandbox!=='function'||typeof createHarnessSession!=='function') process.exit(1)"],
    { cwd: consumer, env, timeout: 30_000 });
    for (const cli of [join(consumer, 'node_modules/.bin/anyswarm'), join(prefix, 'bin/anyswarm')]) {
      const result = await execute(cli, ['--version'], { cwd: directory, env, timeout: 30_000 });
      if (result.stdout.trim() !== version) throw new Error('The public npm CLI reports a different version');
    }
    return { version, channel, sha256: createHash('sha256').update(expected).digest('hex'), sdk: 'passed', cli: 'passed' };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(await verifyNpmRelease({ archive: process.env.ARCHIVE,
      version: process.env.VERSION, channel: process.env.DIST_TAG ?? 'latest' })));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
