import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Agent, Controller, Medium } from '@anyswarm/core/build';
import { researchTrial } from '../../../examples/swarm-program/expressiveness/live/research.js';
import { runLiveFixture } from '../expressiveness/live-fixture.js';

/** Sanitized shape of the two actual #412 R2 mistakes: complete serialized
 * {childId} receipts were sent where only the childId string was accepted.
 * This exercises the original corrected application, not a second guard. */
test('original R2 rejects historical receipts, unknown, unbound, self and revoked IDs before allocating', async () => {
  const trial = researchTrial('R2');
  const original = trial.program.controller!,
    setup = trial.program.setup;
  let medium: Medium;
  let controls: Controller;
  const controllerReady = Promise.withResolvers<void>();
  trial.program = {
    ...trial.program,
    async setup(s, input) {
      return setup(
        {
          ...s,
          async mount(name, spec, req) {
            const value = await s.mount(name, spec, req);
            if (name === 'research') medium = value;
            return value;
          },
        },
        input,
      );
    },
    async controller(c, input) {
      controls = c;
      controllerReady.resolve();
      return original(c, input);
    },
  };
  const rejected: unknown[] = [],
    accepted: unknown[] = [];
  let initial = true;
  const evidence = await runLiveFixture(trial, {
    async lead({ input, call }) {
      if (!initial) {
        await call('research_findings');
        return;
      }
      initial = false;
      await controllerReady.promise;
      const catalog = (await call('research_catalog')) as { documents: string[] };
      const source = catalog.documents[0];
      const valid = (await call('research_spawn')) as { childId: string };
      await call('research_bind', valid);
      const unbound = (await call('research_spawn')) as { childId: string };
      const revoked = (await call('research_spawn')) as { childId: string };
      await call('research_bind', revoked);
      const snapshot = await controls!.snapshot();
      const member = (snapshot.state as { members: Agent[] }).members.find(
        (agent) => agent.id === revoked.childId,
      )!;
      await controls!.bind(member, medium!, [], { requestId: 'revoke-investigator', ifVersion: 1 });
      await setImmediate();
      for (const child of [
        JSON.stringify(valid),
        JSON.stringify(valid),
        'unknown-child',
        unbound.childId,
        input.self.id,
        revoked.childId,
      ]) {
        try {
          await call('research_assign', { child, source });
          assert.fail('Invalid recipient accepted');
        } catch (error) {
          assert.equal((error as { code: string }).code, 'DENIED');
          rejected.push(child);
        }
      }
      accepted.push(await call('research_assign', { child: valid.childId, source }));
      await call('research_start', valid);
    },
    async investigator({ call }) {
      const [{ source }] = (await call('research_task')) as { source: string }[];
      const result = (await call('research_source', { id: source })) as { material: { text: string } };
      await call('research_publish', {
        exports: ['defineSwarm', 'createHost', 'readOnly', 'openRecord'],
        evidence: result.material.text.split('\n').find((line) => line.startsWith('export {'))!,
      });
    },
  });
  assert.equal(rejected.length, 6);
  assert.equal(accepted.length, 1);
  assert.equal(evidence.calls.filter((call) => call.name === 'research_assign' && !call.code).length, 1);
  assert.equal(evidence.report.resources, 'released');
  // Deliberately incomplete R2: this probe must not claim business completion.
  assert.equal(evidence.report.outcome, 'failed');
});
