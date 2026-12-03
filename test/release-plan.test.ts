import assert from 'node:assert/strict';
import test from 'node:test';

const { releasePlan, compareReleaseVersions, validateReleaseChannel } = await import(new URL('../../.github/release-plan.mjs', import.meta.url).href);
const main = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_REPOSITORY: 'AnySwarm/anyswarm', PRIVATE_REPOSITORY: 'false',
  GITHUB_RUN_ID: '47107907008', GITHUB_SHA: '091ec69e334222b0038c55ee8302995faa7c7436' };

test('manual candidates, stable tags, retry and preview dispatch have distinct publication plans', () => {
  const candidate = releasePlan('0.5.1', { ...main, GITHUB_REF: 'refs/heads/feature' });
  assert.deepEqual(candidate, { version: '0.5.1', source_version: '0.5.1', channel: 'latest',
    verify: true, publish_next: false, retry_npm: false });
  assert.equal(releasePlan('0.5.1', { ...main, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.5.1' }).verify, true);
  assert.equal(releasePlan('0.5.1', { ...main, PUBLISH_NPM: 'true' }).verify, false);
  const preview = releasePlan('0.5.1', { ...main, PUBLISH_NEXT: 'true' });
  assert.equal(preview.version, '0.6.0-next.47107907008.g091ec69e3342');
  assert.equal(preview.channel, 'next');
  assert.equal(preview.verify, true);
  assert.equal(preview.publish_next, true);
  assert.deepEqual(releasePlan('0.5.1', { ...main, PUBLISH_NEXT: 'true', GITHUB_RUN_ATTEMPT: '2' }), preview);
  assert.equal(releasePlan('0.5.1', { ...main, PUBLISH_NEXT: 'true', GITHUB_SHA: '0'.repeat(40) }).version,
    '0.6.0-next.47107907008.g000000000000');
  for (const overrides of [
    { PUBLISH_NPM: 'true', PUBLISH_NEXT: 'true' },
    { PUBLISH_NEXT: 'true', GITHUB_REF: 'refs/heads/feature' },
    { PUBLISH_NPM: 'true', GITHUB_REF: 'refs/heads/feature' },
    { PUBLISH_NEXT: 'true', PRIVATE_REPOSITORY: 'true' },
    { PUBLISH_NEXT: 'true', GITHUB_REPOSITORY: 'someone/fork' },
    { PUBLISH_NEXT: 'true', GITHUB_RUN_ID: '0123' },
    { PUBLISH_NEXT: 'true', GITHUB_SHA: 'main' },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.5.2' },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' },
  ]) assert.throws(() => releasePlan('0.5.1', { ...main, ...overrides }));
});

test('release ordering compares numeric preview run IDs and keeps stable versions above their previews', () => {
  assert.equal(compareReleaseVersions('0.5.9', '0.5.10'), -1);
  assert.equal(compareReleaseVersions('0.6.0-next.9.g091ec69e3342', '0.6.0-next.10.g091ec69e3342'), -1);
  assert.equal(compareReleaseVersions('0.6.0-next.10.g091ec69e3342', '0.6.0'), -1);
  assert.equal(compareReleaseVersions('0.7.0-next.1.g091ec69e3342', '0.6.0'), 1);
  assert.throws(() => validateReleaseChannel('0.6.0-next.1.g091ec69e3342', 'latest'));
  assert.throws(() => validateReleaseChannel('0.6.0', 'next'));
});
