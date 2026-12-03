import { fileProtocol } from '../src/core/files/core-file-seed.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isOfficialWorkerImage, WORKER_PROTOCOL } from '../src/core/worker-image.js';
import { selectExecutorDriver } from '../src/core/sandbox/executor-driver.js';
import { executorVersion, type ExecutorSelection } from '../src/core/executor-adapter.js';
import type { DiagnosticCheck } from './local-environment.js';
import { prepareLocalWorker, type LocalWorker } from '../src/core/sandbox/local-worker.js';
import type { LocalExecutorSelection } from '../src/core/sandbox/local-executor.js';

const exec = promisify(execFile);
const protocol = WORKER_PROTOCOL;
const imageIdPattern = /^sha256:[a-f0-9]{64}$/;
const imageReferencePattern = /^[a-z0-9][a-z0-9._/@:+-]{0,254}$/i;

const darwinWorkerPlatform = process.platform === 'darwin' ? `linux/${process.arch === 'x64' ? 'amd64' : process.arch}` : undefined;

type Image = {
  Id: string;
  Os?: string;
  Architecture?: string;
  RepoDigests?: string[];
  Config?: { Labels?: Record<string, string>; Env?: string[] };
};
export type WorkerImage = Partial<Omit<LocalWorker, 'source' | 'executor'>> & { reference: string; id: string; digests: string[]; protocol: string; executor: string; version: string };
type WorkerInspection = { checks: DiagnosticCheck[]; image?: WorkerImage; state: 'unavailable' | 'missing' | 'inspected' };
const remedy = 'Run anyswarm setup to prepare the selected Worker, or set ANYSWARM_WORKER_IMAGE to a compatible image.';

async function inspectWorker(reference: string, driver: ReturnType<typeof selectExecutorDriver>, signal: AbortSignal): Promise<WorkerInspection> {
  if (!imageReferencePattern.test(reference)) return {
    checks: [{ id: 'worker-image', ok: false, detail: 'The configured Worker image reference is invalid.', remedy }], state: 'unavailable',
  };
  let image: Image;
  try {
    const { stdout } = await exec('docker', ['image', 'inspect', '--', reference], { signal, timeout: 8_000, maxBuffer: 1024 * 1024 });
    [image] = JSON.parse(stdout);
    if (!imageIdPattern.test(image?.Id)) throw new Error('Invalid image identity');
  } catch (error) {
    signal.throwIfAborted();
    const absent = /No such image|not found/.test((error as { stderr?: string }).stderr ?? '');
    return {
      checks: [{ id: 'worker-image', ok: false,
        detail: absent ? 'The Worker image is absent from the local Docker cache.' : 'Docker could not inspect the Worker image.',
        remedy }], state: absent ? 'missing' : 'unavailable',
    };
  }
  if (darwinWorkerPlatform && `${image.Os}/${image.Architecture}` !== darwinWorkerPlatform) return {
    checks: [{ id: 'worker-platform', ok: false, detail: `The local Worker must be ${darwinWorkerPlatform} on this Mac.`,
      remedy: 'Select a native Linux Worker, or omit the image and build a Worker from the selected executable.' }],
    state: 'unavailable',
  };
  const labels = image.Config?.Labels ?? {};
  const protocolMatches = labels['org.anyswarm.opensandbox.worker-protocol'] === protocol &&
    labels['org.anyswarm.opensandbox.file-protocol'] === fileProtocol;
  const { kind: executor, version } = driver;
  const installed = labels['org.anyswarm.opensandbox.worker-executors'];
  const actualVersion = labels[`org.anyswarm.opensandbox.${executor}-version`];
  const versionMatches = driver.adapter
    ? actualVersion === version && labels[`org.anyswarm.opensandbox.${executor}-protocol`] === driver.adapter.protocol
    : executorVersion(actualVersion) && (version === undefined || actualVersion === version) &&
      (installed === undefined || installed === 'both' || installed === executor);
  return {
    checks: [
      { id: 'worker-image', ok: true, detail: `Docker resolved ${image.Id}.` },
      { id: 'worker-protocol', ok: protocolMatches,
        detail: protocolMatches ? `The image declares ${protocol} and ${fileProtocol}.` : `The image does not declare the required Worker protocol ${protocol} and ${fileProtocol}.`,
        ...(protocolMatches ? {} : { remedy }) },
      { id: `worker-${executor}`, ok: versionMatches,
        detail: versionMatches ? `The image declares ${executor} ${actualVersion}.` :
          `Image declares ${executor} ${actualVersion ?? 'unavailable'}; expected ${version ?? 'an exact version'}.`,
        ...(versionMatches ? {} : { remedy }) },
    ],
    ...(protocolMatches && versionMatches && actualVersion !== undefined ? { image: { reference, id: image.Id,
      digests: (image.RepoDigests ?? []).filter(value => imageReferencePattern.test(value)), protocol, executor, version: actualVersion } } : {}),
    state: 'inspected',
  };
}

function pullFailure(reference: string, error: unknown): DiagnosticCheck {
  const stderr = (error as { stderr?: string })?.stderr ?? '';
  const failure = /manifest unknown|manifest for .* not found|no matching manifest/i.test(stderr)
    ? ['Registry has no matching manifest', 'Verify the tag and platform, or import a compatible image with docker load.']
    : /unauthorized|authentication required|access denied|pull access denied/i.test(stderr)
      ? ['Registry denied access', 'Check repository access and authenticate the selected Docker engine.']
      : /dial tcp|no such host|connection (refused|reset)|timeout|context deadline exceeded|TLS handshake/i.test(stderr) ||
          (error as { killed?: boolean })?.killed
        ? ['Registry connection failed or timed out', 'Check network, DNS and proxy access from the selected Docker engine, then retry.']
        : ['Docker pull failed', 'Check registry access from the selected Docker engine, or use docker load to import a compatible image.'];
  return { id: 'worker-pull', ok: false, detail: `${failure[0]} for Worker ${reference}.`, remedy: failure[1] };
}

export async function prepareWorkerImage({ requestedImage, executor = 'pi', localExecutor, install, signal, progress }: {
  requestedImage?: string; executor?: ExecutorSelection; localExecutor?: LocalExecutorSelection;
  install: boolean; signal: AbortSignal; progress?: (message: string) => void;
}): Promise<WorkerInspection & { reference: string; source: 'cache' | 'build' | 'pull' }> {
  const driver = selectExecutorDriver(executor);
  const reference = requestedImage ?? driver.adapter?.image;
  if (!reference) {
    if (!localExecutor) return {
      checks: [{ id: 'worker-executor', ok: false, detail: 'Select an installed Pi or Codex with anyswarm setup --backend pi|codex.', remedy }],
      reference: '', source: 'cache', state: 'unavailable',
    };
    try {
      const worker = await prepareLocalWorker(localExecutor, { build: install, signal, progress });
      const { source, ...image } = worker;
      return { image: { ...image, digests: [] }, checks: [{ id: 'worker-image', ok: true, detail: `Docker resolved ${image.id}.` }],
        reference: image.reference, source, state: 'inspected' };
    } catch (error) {
      signal.throwIfAborted();
      if (!['LOCAL_EXECUTOR_UNAVAILABLE', 'LOCAL_WORKER_UNAVAILABLE'].includes((error as { code?: string }).code ?? '')) throw error;
      return { checks: [{ id: 'worker-prepare', ok: false, detail: (error as Error).message }], reference: '', source: 'build', state: 'unavailable' };
    }
  }
  if (isOfficialWorkerImage(reference)) return {
    reference, state: 'unavailable', source: 'cache',
    checks: [{ id: 'worker-image', ok: false, detail: 'Official AnySwarm Worker images are no longer fetched. Select a local backend to build a Worker.' }],
  };
  const cached = await inspectWorker(reference, driver, signal);
  if (!install || cached.image || cached.state !== 'missing' || imageIdPattern.test(reference)) {
    return { ...cached, reference, source: 'cache' };
  }
  progress?.(`Pulling explicitly selected Worker ${reference}`);
  try {
    await exec('docker', ['pull', ...(darwinWorkerPlatform ? ['--platform', darwinWorkerPlatform] : []), '--', reference], { signal, timeout: 15 * 60_000, maxBuffer: 12 * 1024 * 1024 });
  } catch (error) {
    signal.throwIfAborted();
    return { ...cached, reference, source: 'pull', checks: [pullFailure(reference, error)] };
  }
  return { ...(await inspectWorker(reference, driver, signal)), reference, source: 'pull' };
}
