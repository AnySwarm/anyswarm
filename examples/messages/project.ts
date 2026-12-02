import { AnySwarmError, getExecutorCapabilities, observeProjectRuntime, projectConfiguration, ProjectPreflightError, type Harness, type SendOptions } from '@anyswarm/core';
import { runMessageHandoff } from './handoff.js';
import { handoffConfig, type HandoffConfig } from './handoff-config.js';

const messages = {
  id: 'messages', apiVersion: 1,
  async run(context) {
    const config = await projectConfiguration<HandoffConfig>(context, async () => ({ default: handoffConfig() }));
    for (const ms of [config.workTimeoutMs, config.cleanupTimeoutMs]) {
      if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2_147_483_647) {
        throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Messages requires finite work and cleanup time limits');
      }
    }
    const interventions: { agentId: string; operation: string; requestId: string }[] = [];
    const blocked = new Set<string>();
    const waits = new Map<string, AbortController>();
    const assertMember = (agentId: string) => {
      if (blocked.has(agentId)) throw new AnySwarmError('MEMBER_WORK_CANCELLED', 'The owner intervened in this member’s work');
    };
    let business: unknown = { stage: 'put' };
    let observation: ReturnType<typeof observeProjectRuntime> | undefined;
    const { report, submissions } = await runMessageHandoff({ ...config, outputDir: context.outputDir },
      context.signal, undefined, {
        files: context.initial.files, prompt: context.input.prompt,
        artifact: `anyswarm-message-${context.runId}.txt`, ready: context.markRunning,
        observe(runtime) {
          const native = getExecutorCapabilities(config.executor ?? 'pi');
          const controlEffects = (core: unknown) => ({ core, harnessEffects: { memberWork: 'cancelled', status: 'complete' } });
          const intervene = async (operation: 'interrupt' | 'stop', agentId: string, requestId: string) => {
            blocked.add(agentId);
            interventions.push({ agentId, operation, requestId });
            context.emit({ kind: 'user-intervention', agentId, operation, requestId });
            void observation?.refresh();
            try {
              const core = operation === 'interrupt' ? await runtime.interrupt(agentId, { requestId })
                : await runtime.stop(agentId, { timeoutMs: config.cleanupTimeoutMs });
              return controlEffects(core);
            } finally { waits.get(agentId)?.abort(); }
          };
          observation = observeProjectRuntime(runtime, context, () => Object.assign({}, business, { interventions }), {
            capabilities: {
              send: { supported: native.activeSteer, text: true, modes: ['steer'] },
              interrupt: { supported: native.queuedInputCancellation }, stop: { supported: true },
            },
            handlers: {
              send(agentId, payload, request) {
                assertMember(agentId);
                const { input, options } = payload as { input: string; options: SendOptions };
                return runtime.send(agentId, input, { ...options, mode: 'steer', wakeIfIdle: false, requestId: request.operationId });
              },
              interrupt: (agentId, _payload, request) => intervene('interrupt', agentId, request.operationId),
              stop: (agentId, _payload, request) => intervene('stop', agentId, request.operationId),
            },
            async reconcile(operation, agentId, request) {
              if (operation === 'stop') return controlEffects(await runtime.stop(agentId, { timeoutMs: config.cleanupTimeoutMs }));
              const core = await observation!.reconcile(agentId, operation, request.operationId);
              return operation === 'interrupt' ? controlEffects(core) : core;
            },
          });
          return observation.close;
        },
        inputSignal(agentId) {
          assertMember(agentId);
          const wait = new AbortController();
          waits.set(agentId, wait);
          return wait.signal;
        },
        assertMember,
        progress(state) {
          business = state;
          void observation?.refresh();
        },
      });
    const receipt = report.coreClose.status === 'unknown' ? null : report.coreClose.receipt;
    const verified = report.artifactVerification.status === 'passed';
    const cleanup = receipt?.cleanup === 'complete' && receipt.agents.every(agent => agent.execution === 'stopped' && agent.cleanup === 'complete');
    return {
      outcome: report.business.status === 'cancelled' ? 'cancelled'
        : report.business.status !== 'completed' || report.reportSaveFailure ? 'failed' : 'completed',
      reason: report.business.status === 'completed' ? 'completed' : report.business.error.code,
      result: JSON.parse(JSON.stringify({ ...report, submissions })),
      artifacts: (receipt?.agents ?? []).flatMap(agent => agent.artifacts.map(path => ({ agentId: agent.agentId, path }))),
      acceptance: { status: 'not-run' },
      export: { status: verified ? 'complete' : report.artifactVerification.status === 'pending' ? 'pending' : 'failed' },
      cleanup: { status: cleanup ? 'complete' : 'pending', receipt: JSON.parse(JSON.stringify(receipt)) },
    };
  },
} satisfies Harness;

export default messages;
