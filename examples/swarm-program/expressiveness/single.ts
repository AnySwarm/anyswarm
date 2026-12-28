import { defineSwarm } from '@anyswarm/core/build';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { bound, initial, inspect, limits, request } from './common.js';

export async function runSingle(input: string, directory?: string) {
  const program = defineSwarm<string>({
    name: 'single-input',
    async setup(s, value) {
      const output = await s.mount('output', {
        adapter: 'm1.stream', ownership: 'owned', config: { topics: ['done'] },
      }, request('output'));
      const member = await s.spawn({ name: 'solo', profile: 'member' }, request('solo'));
      await s.bind(member, output, [{ topic: 'done', ops: ['append'] }], initial('rights'));
      await s.finishOn({ medium: output, topic: 'done' }, request('finish'));
      await s.activate(member, value, request('input'));
    },
  });
  const executor = scriptExecutor(async port => {
    if (port.cause.kind !== 'start') throw Error('Expected one input');
    await port.invoke(await bound(port, 'output'), 'append', {
      topic: 'done', data: port.cause.value,
    }, request('output'));
  });
  const host = createHost({ directory, profiles: { member: { provider: localProvider(), executor } } });
  return inspect(await host.start(program, input, limits(1), request('single')));
}
