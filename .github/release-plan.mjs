import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const stable = '(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)';
const pattern = new RegExp(`^${stable}(?:-next\\.([1-9][0-9]*)\\.g([a-f0-9]{12}))?$`);

export function releaseVersion(value) {
  const match = typeof value === 'string' && value.match(pattern);
  if (!match) throw new Error(`Unsupported release version: ${value}`);
  return { numbers: match.slice(1, 4).map(BigInt), run: match[4] ? BigInt(match[4]) : null, sha: match[5] };
}

export function validateReleaseChannel(version, channel) {
  const parsed = releaseVersion(version);
  if (!['latest', 'next'].includes(channel) || (channel === 'next') !== (parsed.run !== null)) {
    throw new Error(`Version ${version} cannot be published to ${channel}`);
  }
}

export function compareReleaseVersions(left, right) {
  const a = releaseVersion(left), b = releaseVersion(right);
  for (let i = 0; i < 3; i++) {
    if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] < b.numbers[i] ? -1 : 1;
  }
  if (a.run === null || b.run === null) return a.run === b.run ? 0 : a.run === null ? 1 : -1;
  if (a.run !== b.run) return a.run < b.run ? -1 : 1;
  return a.sha === b.sha ? 0 : a.sha < b.sha ? -1 : 1;
}

export function releasePlan(sourceVersion, env) {
  validateReleaseChannel(sourceVersion, 'latest');
  const flag = name => {
    const value = env[name] ?? 'false';
    if (!['', 'false', 'true'].includes(value)) throw new Error(`Invalid ${name}`);
    return value === 'true';
  };
  const retry = flag('PUBLISH_NPM'), next = flag('PUBLISH_NEXT');
  if (retry && next) throw new Error('publish_npm and publish_next are mutually exclusive');
  if (!['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)) throw new Error('Unsupported release event');
  const tagged = env.GITHUB_EVENT_NAME === 'push';
  if (tagged && (retry || next || env.GITHUB_REF !== `refs/tags/v${sourceVersion}`)) {
    throw new Error('The stable tag must match the source package version');
  }
  if ((retry || next) && env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('npm publication can only be dispatched from main');
  }
  if ((tagged || retry || next) && (env.GITHUB_REPOSITORY !== 'AnySwarm/anyswarm' || env.PRIVATE_REPOSITORY !== 'false')) {
    throw new Error('Publish only from the public AnySwarm/anyswarm repository');
  }
  let version = sourceVersion;
  if (next) {
    if (!/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? '') || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '')) {
      throw new Error('A next release requires its immutable workflow run ID and source commit');
    }
    const [major, minor] = releaseVersion(sourceVersion).numbers;
    version = `${major}.${minor + 1n}.0-next.${env.GITHUB_RUN_ID}.g${env.GITHUB_SHA.slice(0, 12)}`;
  }
  return { version, source_version: sourceVersion, channel: next ? 'next' : 'latest',
    verify: !retry, publish_next: next, retry_npm: retry };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, left, right] = process.argv.slice(2);
    if (command === 'compare') console.log(compareReleaseVersions(left, right));
    else if (command === 'validate') validateReleaseChannel(left, right);
    else if (!command) {
      const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
      for (const [key, value] of Object.entries(releasePlan(version, process.env))) console.log(`${key}=${value}`);
    } else throw new Error('Usage: release-plan.mjs [compare <left> <right> | validate <version> <channel>]');
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
