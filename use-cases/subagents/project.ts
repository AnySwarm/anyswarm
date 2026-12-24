import { addAbortListener } from 'node:events';
import { runSubagentsHarness } from './business.js';
import { createUserQuestionsService } from './services/collaboration-service.js';
import {
  getExecutorCapabilities, type ContextInput, type ContextSendOptions,
  type HarnessJson, type Harness, type SendOptions,
  ProjectPreflightError, observeProjectRuntime, projectConfiguration, type HarnessAgentRegistration, type ExecutorCapabilities,
} from '@anyswarm/core';

const rootInput = {
  description: 'Send nonblank text to Root. Shapes are a string or an object containing text and an optional mode.',
  schema: { anyOf: [{ type: 'string' }, { type: 'object', required: ['text'], additionalProperties: false,
    properties: { text: { type: 'string' }, mode: { enum: ['steer', 'followUp'] } } }] },
} as const;
const configureFields = ['thinkingLevel', 'compaction.enabled', 'retry.enabled', 'steeringMode', 'followUpMode'] as const;
const modes = ['steer', 'followUp'] as const;
const deliveries = ['append', 'nextTurn', ...modes] as const;

function parseInput(payload: HarnessJson) {
  if (typeof payload === 'string' && payload.trim()) return { text: payload, mode: 'steer' as const };
  if (payload && typeof payload === 'object' && 'text' in payload && typeof payload.text === 'string' && payload.text.trim() &&
      Object.keys(payload).every(key => key === 'text' || key === 'mode') &&
      (!('mode' in payload) || payload.mode === 'steer' || payload.mode === 'followUp')) {
    return { text: payload.text, mode: 'mode' in payload && payload.mode === 'followUp' ? 'followUp' as const : 'steer' as const };
  }
  throw Object.assign(new TypeError('Expected nonblank Root text and an optional send mode'), { code: 'INVALID_HARNESS_INPUT' });
}


export function subagentsAgentControls(team: ReturnType<typeof import('./harness/controller.js').createSubagentsController>,
  native: ExecutorCapabilities, reconcile: (agentId: string, operation: string, requestId: string) => Promise<unknown> = async () => ({ status: 'unknown' })):
  Omit<HarnessAgentRegistration, 'runtime'> {
  return {
    fence: team.beginClose,
    reconcile: (operation, agentId, { operationId }, payload) => {
      const text = operation === 'send' && typeof (payload as { input: unknown }).input === 'string';
      const nativeOperation = operation === 'send' && !text ? 'context' : operation;
      const lookup = () => reconcile(agentId, nativeOperation, operationId);
      if (operation === 'stop' || (operation === 'interrupt' && agentId !== team.rootId())) {
        return team.reconcileOwnerControl(operation, agentId, operationId, lookup);
      }
      if (operation === 'interrupt' || operation === 'clearQueue') return team.reconcileRootControl(operation, operationId, lookup);
      if (text) return agentId === team.rootId() ? team.reconcileRootInput(operationId, lookup)
        : team.reconcileMemberInput(agentId, operationId, lookup);
      return lookup();
    },
    capabilities: agentId => ({
      ...(agentId === team.rootId() ? {
        configure: { supported: true, fields: configureFields },
        compact: { supported: true, ...(team.rootBusy() ? { available: false, reason: 'OPERATION_BUSY' } : {}) },
        abortRetry: { supported: true }, clearQueue: { supported: true },
      } : {}),
      send: { supported: native.activeSteer || native.followUp, text: true, context: agentId === team.rootId(),
        modes: modes.filter(mode => mode === 'steer' ? native.activeSteer : native.followUp), deliveries },
      interrupt: { supported: native.queuedInputCancellation },
      stop: { supported: true },
    }),
    handlers: {
      compact: (_agentId, payload, request) => team.compactRoot({ ...(payload as { customInstructions?: string }), requestId: request.operationId }),
      clearQueue: (_agentId, _payload, request) => team.rootQueueControl('clearQueue', request.operationId),
      interrupt: (agentId, _payload, request) => agentId === team.rootId()
        ? team.rootQueueControl('interrupt', request.operationId) : team.ownerControl('interrupt', agentId, request.operationId),
      stop: (agentId, payload, request) => team.ownerControl('stop', agentId, request.operationId, (payload as { reason?: string }).reason),
      send(agentId, payload, request) {
        const { input, options } = payload as { input: string | ContextInput; options: Omit<SendOptions, 'requestId'> | ContextSendOptions };
        return typeof input === 'string' ? team.sendMember(agentId, input, request.operationId, options as SendOptions, request.signal)
          : team.sendRootContext(input, { ...options, requestId: request.operationId } as ContextSendOptions, request.signal);
      },
    },
  };
}

const subagents = {
  id: 'subagents',
  apiVersion: 1,
  input: true,
  inputDescriptor: rootInput,
  lifetimes: ['task', 'interactive'],
  questions: true,
  async run(context) {
    const config = await projectConfiguration<Parameters<typeof runSubagentsHarness>[0]>(context, () => import('./config.js'));
    if (![config.workTimeoutMs ?? 120_000, config.closeTimeoutMs ?? 30_000]
      .every(limit => Number.isSafeInteger(limit) && limit > 0 && limit <= 2_147_483_647)) {
      throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Subagents requires finite work and close waits');
    }
    if (config.workspace) throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'The project entry uses private Subagents work directories');
    let observation: ReturnType<typeof observeProjectRuntime> | undefined;
    try {
      const result = await runSubagentsHarness({
        ...config, goal: context.input.prompt, files: context.initial.files, outputDir: context.outputDir,
        collect: config.collect ?? { paths: ['.'], includeGit: false, maxBytes: 16 * 1024 ** 2, required: true },
      }, context.signal, context.lifetime === 'interactive' ? async (harness, signal) => {
        const stopped = Promise.withResolvers<never>();
        const abort = addAbortListener(signal, () => stopped.reject(signal.reason));
        const check = (event: NonNullable<ReturnType<typeof harness.lastReply>>) => {
          if (event.type === 'exit') stopped.reject(Object.assign(new Error('Root Session ended'), { code: 'ROOT_EXITED' }));
        };
        const unsubscribe = harness.onReply(check);
        try {
          signal.throwIfAborted();
          const last = harness.lastReply();
          if (last) check(last);
          return await stopped.promise;
        } finally {
          abort[Symbol.dispose]();
          unsubscribe();
        }
      } : undefined, {
        childFiles: context.initial.files,
        onChange: () => { void observation?.refresh(); },
        userQuestions: context.clientCapabilities.questions ? createUserQuestionsService(context) : undefined,
        onRuntime: (runtime, team) => {
          observation = observeProjectRuntime(runtime, context, team.exportState,
            subagentsAgentControls(team, getExecutorCapabilities(config.executor ?? 'pi'),
              (agentId, operation, requestId) => observation!.reconcile(agentId, operation, requestId)));
        },
        onReady: harness => {
          context.registerInput((input, { operationId, signal, binding }) => {
            const { text, mode } = parseInput(input);
            return harness.input(text, { operationId }, { mode }, signal, binding as number);
          }, rootInput, input => {
            parseInput(input);
            return harness.inputFence();
          }, (_input, { operationId }) => harness.reconcileInput(operationId,
            () => observation!.reconcile(harness.rootId, 'send', operationId)));
          context.markRunning();
        },
      }, context.runWithRuntime);
      return { ...result, acceptance: { status: 'not-run' } };
    } finally {
      observation?.close();
    }
  },
} satisfies Harness;

export default subagents;
