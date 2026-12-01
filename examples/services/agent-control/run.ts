import { readFile } from 'node:fs/promises';
import { createRuntime, runInput, ServiceRegistry, type CreateRuntimeOptions } from '@anyswarm/anyswarm';
import { agentControlProfiles } from './profiles.js';

export async function runControlDemo(
  config: Omit<CreateRuntimeOptions, 'profiles' | 'services' | 'maxAgents'>,
  image: string,
) {
  const runtime = await createRuntime({
    ...config, profiles: agentControlProfiles('default', image),
    services: new ServiceRegistry(), maxAgents: 2,
  });
  try {
    const lead = await runtime.spawn({
      profile: 'lead', requestId: 'lead',
      files: { 'flow.sh': { encoding: 'utf8', data: await readFile(new URL('./flow.sh', import.meta.url), 'utf8') } },
    });
    const turn = await runInput(runtime, lead.id, 'Run bash flow.sh and report the send and stop receipts.', { requestId: 'control-demo', timeoutMs: 120_000 });
    return { runtimeId: runtime.id, turn };
  } finally {
    await runtime.close();
  }
}
