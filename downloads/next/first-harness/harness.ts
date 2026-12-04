import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRuntime, createSandbox, projectConfiguration, ProjectPreflightError, runInput, ServiceRegistry,
  type CloseReceipt, type Harness, type HarnessJson } from '@anyswarm/core';
import type { FirstHarnessConfiguration } from './config.js';
import { createHandoff } from './handoff.js';

const channelPattern = /^[a-z][a-z0-9-]{0,23}$/;
const json = (value: unknown): HarnessJson => JSON.parse(JSON.stringify(value));
const failed = (code: string, message: string) => Object.assign(new Error(message), { code });

const firstHarness = {
  id: 'first-harness', apiVersion: 1, questions: true,
  async run(context) {
    const config = await projectConfiguration<FirstHarnessConfiguration>(context, () => import('./config.js'));
    const presetChannel = config.channel ?? 'preview';
    if (!context.clientCapabilities.questions && !channelPattern.test(presetChannel)) {
      throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Set channel or ANYSWARM_FIRST_CHANNEL to a lowercase release channel such as preview or beta-east (at most 24 characters).');
    }
    if (!config.models || typeof config.models !== 'object' || Array.isArray(config.models) || typeof config.model !== 'string') {
      throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Provide a models map and select one of its aliases with model.');
    }
    const model = config.models[config.model];
    const protocol = model?.protocol && typeof model.protocol === 'object' ? model.protocol.clientProtocol : model?.protocol ?? 'responses';
    const executor = typeof config.executor === 'string' ? config.executor : config.executor?.kind;
    if (!Object.hasOwn(config.models, config.model) || !model || model.protocol === null ||
        (executor === 'codex' && protocol !== 'responses') ||
        (executor === 'pi' && protocol !== 'responses' && protocol !== 'chat-completions')) {
      throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Select a configured model alias. Codex requires the Responses protocol; Pi also supports Chat Completions.');
    }

    const reference = randomBytes(6).toString('hex');
    const handoff = createHandoff();
    const services = new ServiceRegistry();
    services.register('handoff', handoff.service, { toolMode: 'cli' });
    const turn = { signal: context.signal, timeoutMs: 120_000 };
    let phase = 'starting';
    let writerId: string | undefined;
    let channel: string | undefined;
    let expected: Buffer | undefined;
    let closed: CloseReceipt | undefined;
    let unobserve: (() => void) | undefined;

    let outcome;
    try {
      outcome = await context.runWithRuntime({
        createRuntime: () => createRuntime({
          sandbox: createSandbox(config.sandbox), connection: config.connection, executor: config.executor, models: config.models,
          services, maxAgents: 2, outputDir: context.outputDir,
          profiles: {
            publisher: {
              model: config.model, image: config.image, writable: false, services: { handoff: ['publish'] },
              addedSystemPrompt: 'Read release-data.txt. Publish its reference and one short question asking for a release channel. The Harness supplies the preset channel or asks its explicit question client. Run swarm service invoke handoff publish --help for arguments. Use the workspace for reading files.',
            },
            writer: {
              model: config.model, image: config.image, services: { handoff: ['take'] }, writable: true,
              addedSystemPrompt: 'Run swarm service invoke handoff take using the exact shell command supplied in your task. Use your command execution tool in the writable workspace. The command reads the reference from the Service and writes delivery.txt with two newline-terminated lines.',
            },
          },
        }),
        async run(runtime) {
          unobserve = context.registerAgentControls({ runtime });
          context.markRunning();
          phase = 'publish';
          const publisher = await runtime.spawn({
            requestId: 'spawn-publisher', profile: 'publisher',
            files: { ...context.initial.files, 'release-data.txt': { encoding: 'utf8', data: `${reference}\n` } },
          });
          await runInput(runtime, publisher.id, [
            context.input.prompt,
            'Read the reference in release-data.txt.',
            'Publish the real reference with --reference=<reference> and --question=<quoted text> or use JSON on stdin.',
            'Use request ID publish-release. Finish when the handoff succeeds.',
          ].join(' '), { ...turn, requestId: 'publisher-turn' });
          const note = handoff.evidence().note;
          if (note?.reference !== reference || note.author !== publisher.id) {
            throw failed('HANDOFF_NOT_VERIFIED', 'The authenticated publisher did not hand off its sandbox reference.');
          }

          phase = 'channel';
          const answer = context.clientCapabilities.questions
            ? await context.askUser({ requestId: 'release-channel', kind: 'text', text: note.question, agentId: publisher.id, timeoutMs: 120_000 },
              { id: 'release-handoff', agentId: publisher.id, signal: context.signal })
            : presetChannel;
          channel = typeof answer === 'string' ? answer.trim() : undefined;
          if (!channel || !channelPattern.test(channel)) throw failed('INVALID_CHANNEL', 'The release channel must start with a lowercase letter and contain at most 24 lowercase letters, digits or hyphens.');

          phase = 'write';
          const writer = await runtime.spawn({
            requestId: 'spawn-writer', profile: 'writer', files: context.initial.files,
            collect: { paths: ['delivery.txt'], maxBytes: 4096, includeGit: false, required: true },
          });
          writerId = writer.id;
          await runInput(runtime, writer.id, `The user chose channel ${channel}. Run the following exact command with your command execution tool in your workspace:
swarm service invoke handoff take --request-id take-release | node -e 'const { reference } = JSON.parse(require("node:fs").readFileSync(0, "utf8")).result; console.log("reference=" + reference); console.log("channel=${channel}");' > delivery.txt
Finish when the command succeeds.`, { ...turn, requestId: 'writer-turn' });
          if (handoff.evidence().read?.reader !== writer.id) throw failed('HANDOFF_NOT_READ', 'The authenticated writer did not read the published handoff.');

          phase = 'verify-sandbox';
          expected = Buffer.from(`reference=${reference}\nchannel=${channel}\n`);
          const snapshot = await runtime.files.snapshot(writer.id, { requestId: 'verify-delivery', paths: ['delivery.txt'], maxBytes: 4096 });
          const file = snapshot.files['delivery.txt'];
          if (!file || !Buffer.from(file.data, file.encoding).equals(expected)) {
            throw failed('DELIVERY_BYTES_MISMATCH', 'The sandbox delivery does not match the published reference and chosen channel.');
          }
          phase = 'export';
          return { sandboxBytesVerified: true };
        },
        // Capture ownership evidence only. Business verification below must not
        // throw from afterClose, whose errors are classified as cleanup failures.
        afterClose(receipt) { closed = receipt; },
        closeTimeoutMs: 60_000,
        detail: () => ({ phase }),
      });
    } finally { unobserve?.(); }

    const writerReceipt = closed?.agents.find(agent => agent.agentId === writerId);
    const directory = writerReceipt?.artifacts.find(path => path.endsWith('/artifacts/files'));
    const delivery = directory ? join(directory, 'delivery.txt') : undefined;
    const bytes = delivery ? await readFile(delivery).catch(() => undefined) : undefined;
    const pending = outcome.export?.status === 'pending' || (writerId !== undefined && closed === undefined);
    const verification = outcome.outcome === 'completed' && delivery && bytes && expected && bytes.equals(expected)
      ? { file: delivery, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } : undefined;
    const wrongBytes = bytes && expected && !bytes.equals(expected);
    const verificationFailure = outcome.outcome === 'completed' && !verification && (wrongBytes || !pending)
      ? { stage: 'verify-export', code: bytes ? 'EXPORTED_BYTES_MISMATCH' : 'DELIVERY_EXPORT_MISSING' } : undefined;
    const { note, read } = handoff.evidence();
    return {
      ...outcome,
      ...(verificationFailure ? { outcome: 'failed' as const, reason: verificationFailure.code } : {}),
      result: { ...(outcome.result as Record<string, HarnessJson>), verificationFailure: verificationFailure ?? null,
        handoff: { author: note?.author ?? null, publishRequestId: note?.requestId ?? null, read: read ?? null, channel: channel ?? null } },
      acceptance: verification ? { status: 'verified', ...verification } : { status: 'unverified' },
      artifacts: [...outcome.artifacts, ...(verification ? [{ path: verification.file, sha256: verification.sha256 }] : [])],
      ...(writerId ? { export: { status: pending ? 'pending' as const : bytes ? 'complete' as const : 'failed' as const,
        receipt: json(writerReceipt ?? null) } } : {}),
    };
  },
} satisfies Harness;

export default firstHarness;
