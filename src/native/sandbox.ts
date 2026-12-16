import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createRuntime, createSandbox, resolveSandboxConnection, ServiceRegistry, workerImageFor,
  type Runtime } from '../core/index.js';
import { fileSpool } from '../core/files/core-file-seed.js';
import { captureProject } from '../harness/project-input.js';
import type { NativeSession, SessionOptions } from './contracts.js';

// This adds a guard for common credential files and the configured credentials.
// Users must still review the tracked working tree before allowing a remote copy.
const sensitive = /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$).*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519|ecdsa)|credentials\.json|[^/]+\.(?:key|p12|pfx|pem))$/i;

async function close(runtime: Runtime) {
  const receipt = await runtime.close({ timeoutMs: 30_000 });
  if (receipt.cleanup !== 'complete' || receipt.agents.some(agent =>
    agent.execution !== 'stopped' || agent.cleanup !== 'complete')) {
    throw new Error(`OpenSandbox cleanup pending for ${runtime.id}. Retry stop and inspect the Core report.`);
  }
  return receipt;
}

// Give each member its own Core lifecycle so a single stop exports its work
// and releases every owned resource independently of the other members.
export async function openSandbox(options: SessionOptions): Promise<NativeSession> {
  const { ANYSWARM_MODEL_URL: url, ANYSWARM_MODEL_TOKEN: token, ANYSWARM_MODEL_PROVIDER: provider } = process.env;
  const model = options.model ?? process.env.ANYSWARM_MODEL_ID;
  if (!url || !model) throw new Error('Configure ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID or --model for OpenSandbox.');
  const { image, advertiseHost, publicUrl, executor: saved, endpointSource: _source, ...settings } = resolveSandboxConnection();
  const executor = process.env.ANYSWARM_EXECUTOR ?? saved ?? 'pi';
  if (executor !== 'pi' && executor !== 'codex') throw new Error('ANYSWARM_EXECUTOR must be pi or codex.');
  if (!/^[a-zA-Z0-9_-]+$/.test(options.member)) throw new Error('Invalid sandbox member.');
  const outputDir = join(options.shared, `sandbox-${options.member}`);
  await mkdir(outputDir, { mode: 0o700 });
  const deadline = AbortSignal.timeout(30_000);
  const capture = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  capture.throwIfAborted();
  const { files } = await captureProject(options.cwd, outputDir, capture, undefined, true);
  const spool = fileSpool(files)!;
  let runtime: Runtime | undefined;
  let unsubscribe: (() => void) | undefined;
  try {
    let id: string;
    try {
      for (const entry of spool.entries) {
        options.signal?.throwIfAborted();
        const bytes = await readFile(join(spool.directory, entry.file));
        if (sensitive.test(entry.path) || /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(bytes.toString()) ||
            [token, settings.apiKey].some(key => key && bytes.includes(key))) {
          throw new Error('Sandbox snapshot contains a potentially sensitive tracked file. Review the project before exporting it.');
        }
      }
      options.signal?.throwIfAborted();
      runtime = await createRuntime({
        executor, sandbox: createSandbox(settings), connection: { advertiseHost, publicUrl },
        models: { default: { provider: provider ?? 'openai', model, upstream: {
          url, headers: token ? { authorization: `Bearer ${token}` } : {},
        } } },
        services: new ServiceRegistry(), maxAgents: 1, outputDir,
        profiles: { peer: {
          model: 'default', image: image ?? workerImageFor(executor), writable: true,
          collect: { paths: ['.'], includeGit: false, required: true, maxBytes: 256 * 1024 ** 2 },
        } },
      });
      options.signal?.throwIfAborted();
      // Core owns the spawn signal. Start its normal close path immediately
      // so a pending provider preflight cannot continue into allocation.
      const starting = runtime;
      const cancel = () => { void close(starting).catch(() => {}); };
      options.signal?.addEventListener('abort', cancel, { once: true });
      try {
        id = (await starting.spawn({ profile: 'peer', requestId: randomUUID(), files })).id;
        options.signal?.throwIfAborted();
      } finally {
        options.signal?.removeEventListener('abort', cancel);
      }
    } finally {
      await rm(spool.directory, { recursive: true, force: true });
    }

    const core = runtime;
    let lastOutput = '';
    let pendingInterrupt: string | undefined;
    unsubscribe = core.onEvent(event => {
      if (!('agentId' in event) || event.agentId !== id) return;
      if (event.type === 'output') {
        lastOutput = event.text.slice(-4096);
        options.event({ type: 'output', text: lastOutput });
      }
      if (event.type === 'settled' && !pendingInterrupt && event.outcome !== 'failed') options.event({ type: 'idle' });
      if ((event.type === 'error' && event.fatal) || (event.type === 'settled' && event.outcome === 'failed') ||
          (event.type === 'exit' && !event.expected)) {
        options.event({ type: 'failed', error: 'Sandbox execution failed. Check the Core report.' });
      }
    });
    options.event({ type: 'started', session: `${core.id}/${id}` });
    return {
      async send(message) {
        if (pendingInterrupt) throw new Error('Retry the pending sandbox interruption before sending input.');
        lastOutput = '';
        const requestId = randomUUID();
        let receipt = await core.send(id, message, { requestId });
        if (receipt.status === 'unknown') receipt = await core.send(id, message, { requestId });
        if (receipt.status !== 'accepted') throw new Error('Sandbox input admission unknown. Check the Core report before retrying.');
      },
      async interrupt() {
        pendingInterrupt ??= randomUUID();
        const receipt = await core.interrupt(id, { requestId: pendingInterrupt, timeoutMs: 10_000 });
        if (receipt.status !== 'interrupted') throw new Error('Sandbox interruption unconfirmed. Retry interrupt.');
        pendingInterrupt = undefined;
        options.event({ type: 'idle', interrupted: true });
      },
      async stop() {
        unsubscribe?.();
        const receipt = await close(core);
        const directory = receipt.agents.find(agent => agent.agentId === id)?.artifacts[1];
        if (!directory) throw new Error('Sandbox closed without a verified project export.');
        options.event({ type: 'output', text: [lastOutput, `Isolated project exported to ${directory}`].filter(Boolean).join('\n') });
      },
    };
  } catch (error) {
    unsubscribe?.();
    if (runtime) {
      const core = runtime;
      try {
        await close(core);
      } catch {
        // Keep the runtime reachable for another stop even if spawn failed.
        const message = `Sandbox startup failed and cleanup is pending for ${core.id}. Retry stop.`;
        options.event({ type: 'failed', error: message });
        const unavailable = async () => { throw new Error(message); };
        return { send: unavailable, interrupt: unavailable, async stop() { await close(core); } };
      }
    }
    throw error;
  }
}
