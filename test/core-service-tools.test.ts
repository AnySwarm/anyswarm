import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, ServiceRegistry } from '@anyswarm/anyswarm';
import { runtimeSettings } from './fixtures/core-runtime-settings.js';

const configuration = {
  sandbox: { lifecycleBaseUrl: 'http://127.0.0.1:1/v1' }, isolation: { network: 'api' },
  bridge: { host: '127.0.0.1', publicUrl: 'http://172.17.0.1:{port}' },
  models: { default: { provider: 'controlled', model: 'k3', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } } },
};
const runtimes = new WeakMap<any, any[]>();
const base = { model: 'default', image: 'test', writable: true };

async function options(t: any, profile: any, executor: 'pi' | 'codex' = 'pi') {
  const outputDir = await mkdtemp(join(tmpdir(), 'anyswarm-service-tools-'));
  t.after(async () => {
    await Promise.all((runtimes.get(t) ?? []).map(runtime => runtime.close()));
    await rm(outputDir, { recursive: true, force: true });
  });
  return { ...runtimeSettings({ ...configuration, executor }), profiles: { worker: { ...base, ...profile } },
    services: new ServiceRegistry(), maxAgents: 1, outputDir };
}

test('Profile exposes an empty local loadout independently from Service grants', async t => {
  const runtime = await createRuntime(await options(t, { tools: [], addedSystemPrompt: 'Share findings.' }));
  runtimes.set(t, [...(runtimes.get(t) ?? []), runtime]);
  const profile = runtime.profiles.get('worker')!.profile;
  assert.deepEqual(profile.tools, []);
  assert.equal(profile.addedSystemPrompt, 'Share findings.');
  assert.deepEqual(profile.services, {});
});

test('obsolete Profile settings identify their replacement before allocation', async t => {
  for (const obsolete of [{ prompt: 'old' }, { session: { tools: [] } }]) {
    await assert.rejects(createRuntime(await options(t, obsolete)), error => {
      assert.match(error.message, /Profile\.(?:prompt|session\.tools).*Profile\.(?:addedSystemPrompt|tools)/);
      assert.equal(error.cleanup, 'complete');
      return true;
    });
  }
});

test('Pi CLI without Bash and Codex unsupported tool modes fail before allocating a Sandbox', async t => {
  const grants = { services: { agent: ['get'] } };
  await assert.rejects(createRuntime(await options(t, { ...grants, tools: [], serviceToolMode: 'cli' })), /requires bash/);
  for (const serviceToolMode of ['direct', 'code']) {
    await assert.rejects(createRuntime(await options(t, { ...grants, serviceToolMode }, 'codex')), /direct\/code are unsupported/);
  }
  await assert.rejects(createRuntime(await options(t, { tools: [] }, 'codex')), /Codex does not support Profile.tools/);
  const runtime = await createRuntime(await options(t, { ...grants, serviceToolMode: 'cli' }, 'codex'));
  runtimes.set(t, [...(runtimes.get(t) ?? []), runtime]);
  assert.equal(runtime.profiles.get('worker')!.profile.serviceToolMode, 'cli');
});
