import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import { defineSwarm } from '@anyswarm/core/build';
import { scriptExecutor, localProvider } from '@anyswarm/core/adapters';
import { openRecord } from '@anyswarm/core/analysis';
import {
  bound,
  request,
  initial,
  limits,
  stopWhenQuiet,
} from '../../../examples/swarm-program/expressiveness/common.js';
import { AgenshSystem } from '../../../examples/swarm-program/expressiveness/reference/agensh/system.js';
import { RunClock } from '../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
import {
  IdentityDirectory,
  type Identity,
} from '../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';

test('a closed recipient fails before dispatch and cannot leave an unknown effect or redirect to a replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agensh-recipient-'));
  const identity = (name: string): Identity => ({
    slot: name,
    username: name,
    generation: 1,
    gitId: 1,
    mmId: name,
    password: '',
    gitToken: '',
    gitTokenId: 0,
    mmToken: '',
  });
  const sender = identity('sender'),
    recipient = identity('old');
  let current = recipient;
  const sends: string[] = [];
  const identities = new IdentityDirectory(
    ':memory:',
    {
      gitea: '',
      mattermost: '',
      gitAuthorization: '',
      mmAuthorization: '',
      organization: '',
      gitTeam: 1,
      mmTeam: '',
      channels: [],
    },
    new RunClock(0, 1_800_000),
  );
  identities.current = (slot) => (slot === sender.slot ? sender : current);
  identities.direct = async (_, to) => {
    sends.push(to.username);
    if (current !== recipient) throw Error('stale remote account');
    return { id: 'receipt' };
  };
  const system = new AgenshSystem({ identities, directory, slots: ['sender', 'old'], brief: 'Test' });
  system.generations.set(recipient.username, recipient);
  const errors: string[] = [];
  let replayed = false;
  const executor = scriptExecutor(async (port) => {
    const messages = await bound(port, 'messages');
    const send = (id: string) => port.invoke(messages, 'send', { to: 'old', text: 'Update' }, request(id));
    const first = await send('first');
    current = { ...recipient, retired: true };
    replayed = (await send('first')).operationId === first.operationId;
    for (const state of [current, { ...recipient, generation: 2, username: 'successor' }]) {
      current = state;
      try {
        await send('fresh-' + state.generation);
      } catch (error) {
        errors.push((error as { code: string }).code);
      }
    }
  });
  const swarm = defineSwarm<null>({
    name: 'recipient-check',
    async setup(s) {
      const medium = await s.mount(
        'messages',
        { adapter: 'messages', ownership: 'attached', config: {} },
        request('mount'),
      );
      const peer = await s.spawn({ name: 'sender', profile: 'peer' }, request('spawn'));
      system.members.set(peer.id, sender);
      await s.bind(peer, medium, [{ topic: 'private', ops: ['send'] }], initial('bind'));
      await s.activate(peer, null, request('go'));
    },
  });
  try {
    const host = createHost({
      attached: system.attached(),
      profiles: { peer: { provider: localProvider(), executor } },
    });
    const handle = await host.start(swarm, null, limits(1), request('run'));
    await stopWhenQuiet(handle);
    const report = await handle.result();
    assert.equal(replayed, true);
    assert.deepEqual(errors, ['DENIED', 'DENIED']);
    assert.deepEqual(sends, ['old']);
    assert.deepEqual(report.unresolved, []);
    assert.equal(openRecord(await handle.exportRecord()).verify().verdict, 'consistent');
  } finally {
    await system.close();
    identities.close();
    await rm(directory, { recursive: true, force: true });
  }
});
