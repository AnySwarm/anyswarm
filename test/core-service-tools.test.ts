import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotProfiles } from '../src/core/config.js';

const models = { default: {} } as any;
const base = { model: 'default', image: 'test', writable: true };

test('Profile exposes an empty local loadout independently from Service grants', () => {
  const profiles = snapshotProfiles({ worker: { ...base, tools: [], addedSystemPrompt: 'Share findings.' } } as any, models, new Map());
  assert.deepEqual(profiles.get('worker'), { ...base, tools: [], addedSystemPrompt: 'Share findings.', services: {} });
  for (const obsolete of [{ prompt: 'old' }, { session: { tools: [] } }]) {
    assert.throws(() => snapshotProfiles({ worker: { ...base, services: {}, ...obsolete } } as any, models, new Map()), /Profile\.(?:prompt|session\.tools).*Profile\.(?:addedSystemPrompt|tools)/);
  }
});
