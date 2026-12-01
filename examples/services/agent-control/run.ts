import { readFile } from 'node:fs/promises';
import { createRuntime, runInput, ServiceRegistry, type CreateRuntimeOptions } from '@anyswarm/anyswarm';

export async function runControlDemo(
  config: Omit<CreateRuntimeOptions, 'profiles' | 'services' | 'maxAgents'>,
  image: string,
) {
  // Core adds the built-in agent Service to this registry. The lead grants name its operations.
  const services = new ServiceRegistry();
  const base = { model: 'default', image, writable: false };
  const runtime = await createRuntime({
    ...config, services, maxAgents: 2,
    profiles: {
      lead: { ...base, tools: ['bash'], serviceToolMode: 'cli',
        services: { agent: ['spawn', 'get', 'send', 'stop'] }, spawnProfiles: ['child'] },
      child: { ...base, tools: [], services: {} },
    },
  });
  let turn;
  let close;
  let stage: 'spawn' | 'input' = 'spawn';
  let failure: { stage: 'spawn' | 'input'; code: string; message: string } | undefined;
  try {
    const lead = await runtime.spawn({
      profile: 'lead', requestId: 'lead',
      files: { 'flow.sh': { encoding: 'utf8', data: await readFile(new URL('./flow.sh', import.meta.url), 'utf8') } },
    });
    stage = 'input';
    turn = await runInput(runtime, lead.id, 'Use Bash to run bash flow.sh once. Report the send and stop receipts.',
      { requestId: 'control-demo', timeoutMs: 120_000 });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code : 'AGENT_CONTROL_FAILED';
    failure = { stage, code, message: `Agent Control ${stage} failed. Inspect the Runtime report.` };
  } finally {
    close = await runtime.close();
  }
  return { runtimeId: runtime.id, turn, failure, close, reportPath: close.reportPath };
}
