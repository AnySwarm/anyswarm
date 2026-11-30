import { fileProtocol } from '../src/core/files/core-file-seed.js';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { workerImageFor, WORKER_PROTOCOL } from '../src/core/worker-image.js';
import { selectExecutorDriver } from '../src/core/sandbox/executor-driver.js';
import type { ExecutorSelection } from '../src/core/executor-adapter.js';
import type { DiagnosticCheck } from './local-environment.js';

const exec = promisify(execFile);
const protocol = WORKER_PROTOCOL;
const imageIdPattern = /^sha256:[a-f0-9]{64}$/;
const imageReferencePattern = /^[a-z0-9][a-z0-9._/@:+-]{0,254}$/i;

type Image = {
  Id: string;
  RepoDigests?: string[];
  Config?: { Labels?: Record<string, string>; Env?: string[] };
};
export type WorkerImage = { reference: string; id: string; digests: string[]; protocol: string; executor: string; version: string };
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
  const labels = image.Config?.Labels ?? {};
  const protocolMatches = labels['org.anyswarm.opensandbox.worker-protocol'] === protocol &&
    labels['org.anyswarm.opensandbox.file-protocol'] === fileProtocol;
  const { kind: executor, version } = driver;
  const installed = labels['org.anyswarm.opensandbox.worker-executors'];
  const actualVersion = labels[`org.anyswarm.opensandbox.${executor}-version`];
  const versionMatches = driver.adapter
    ? actualVersion === version && labels[`org.anyswarm.opensandbox.${executor}-protocol`] === driver.adapter.protocol
    : actualVersion === version && (installed === undefined || installed === 'both' || installed === executor);
  return {
    checks: [
      { id: 'worker-image', ok: true, detail: `Docker resolved ${image.Id}.` },
      { id: 'worker-protocol', ok: protocolMatches,
        detail: protocolMatches ? `The image declares ${protocol} and ${fileProtocol}.` : `The image does not declare the required Worker protocol ${protocol} and ${fileProtocol}.`,
        ...(protocolMatches ? {} : { remedy }) },
      { id: `worker-${executor}`, ok: versionMatches,
        detail: versionMatches ? `The image declares ${executor} ${version}.` :
          `Image declares ${executor} ${actualVersion ?? 'unavailable'}; selected ${version} within ${driver.compatibleVersions.join(', ')}.`,
        ...(versionMatches ? {} : { remedy }) },
    ],
    ...(protocolMatches && versionMatches ? { image: { reference, id: image.Id,
      digests: (image.RepoDigests ?? []).filter(value => imageReferencePattern.test(value)), protocol, executor, version } } : {}),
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

export async function prepareWorkerImage({ packageRoot, requestedImage, executor = 'pi', install, signal, progress }: {
  packageRoot: string; requestedImage?: string; executor?: ExecutorSelection; install: boolean; signal: AbortSignal;
  progress?: (message: string) => void;
}): Promise<WorkerInspection & { reference: string; source: 'cache' | 'build' | 'pull' }> {
  const driver = selectExecutorDriver(executor);
  const reference = requestedImage ?? workerImageFor(executor);
  const cached = await inspectWorker(reference, driver, signal);
  const sourceBuild = !requestedImage && !driver.adapter;
  if (!install || cached.image || cached.state === 'unavailable' || (cached.state === 'inspected' && !sourceBuild)) {
    return { ...cached, reference, source: 'cache' };
  }

  if (requestedImage && imageIdPattern.test(requestedImage)) return { ...cached, reference, source: 'cache' };
  if (!sourceBuild) {
    progress?.(`Pulling Worker ${reference}`);
    try {
      await exec('docker', ['pull', '--', reference], { signal, timeout: 15 * 60_000, maxBuffer: 12 * 1024 * 1024 });
    } catch (error) {
      signal.throwIfAborted();
      return { ...cached, reference, source: 'pull', checks: [pullFailure(reference, error)] };
    }
    return { ...(await inspectWorker(reference, driver, signal)), reference, source: 'pull' };
  }

  const buildArgs = ['--build-arg', `WORKER_EXECUTOR=${driver.kind}`, '--build-arg', `${driver.kind.toUpperCase()}_VERSION=${driver.version}`];
  progress?.(`Building Worker ${reference} from the bundled Dockerfile`);
  try {
    await exec('docker', ['build', '--file', join(packageRoot, 'deploy/worker/Dockerfile'), '--tag', reference,
      ...buildArgs, packageRoot], { signal, timeout: 15 * 60_000, maxBuffer: 12 * 1024 * 1024 });
  } catch {
    signal.throwIfAborted();
    return { ...cached, reference, source: 'build', checks: [{ id: 'worker-build', ok: false,
      detail: `Docker could not build Worker ${reference}.`,
      remedy: 'Check Docker access to the Node base image and build access to Debian and npm. To see the build error, run in the installed package directory or matching source checkout:\n' +
        `  docker build -f deploy/worker/Dockerfile -t ${reference} ${buildArgs.join(' ')} .\n` +
        'Or import a compatible Worker with docker load and use ANYSWARM_WORKER_IMAGE to select it.' }] };
  }
  return { ...(await inspectWorker(reference, driver, signal)), reference, source: 'build' };
}
