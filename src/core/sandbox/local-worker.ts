import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PACKAGE_VERSION, WORKER_PROTOCOL } from '../worker-image.js';
import { fileProtocol } from '../files/core-file-seed.js';
import type { ExecutorKind } from '../backend-config.js';
import { snapshotLinuxExecutor, snapshotLocalExecutor, executorFailure, type LocalExecutorSelection } from './local-executor.js';

const execute = promisify(execFile);
const sdkRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const imageId = /^sha256:[a-f0-9]{64}$/;
const label = 'org.anyswarm.opensandbox.';
const workerBuildTimeoutMinutes = 30;
const workerBuildTimeoutMs = workerBuildTimeoutMinutes * 60_000;
const workerInputs = [
  'package.json', 'npm-shrinkwrap.json', 'dist/src', 'dist/scripts',
  'deploy/worker/Dockerfile', 'deploy/worker/pi-models.json', 'dist/use-cases/taskpool/cli.js',
];

export type LocalWorker = {
  reference: string;
  id: string;
  protocol: string;
  executor: ExecutorKind;
  version: string;
  executorEntry: string;
  executorDigest: string;
  sdkVersion: string;
  sdkDigest: string;
  fingerprint: string;
  source: 'cache' | 'build';
};

export function workerFailure(message: string) {
  return Object.assign(new Error(message), { code: 'LOCAL_WORKER_UNAVAILABLE' });
}

export async function localDockerSocket(signal?: AbortSignal) {
  const { stdout } = await execute('docker', ['context', 'inspect'], { signal, timeout: 10_000 });
  const [context] = JSON.parse(stdout);
  const configured = context?.Endpoints?.docker?.Host;
  const endpoint = process.env.DOCKER_CONTEXT ? configured : process.env.DOCKER_HOST ?? configured;
  if (typeof endpoint !== 'string' || !endpoint.startsWith('unix://')) {
    throw workerFailure('Local Worker preparation needs a same-host Unix Docker socket. Select a local Docker context or an explicit Worker image.');
  }
  return realpath(endpoint.slice(7));
}

async function stageSdk(context: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  async function copy(path: string) {
    signal.throwIfAborted();
    const stat = await readdir(join(sdkRoot, path), { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
    });
    if (stat) {
      for (const entry of stat.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        if (!entry.isFile() && !entry.isDirectory()) throw workerFailure('The SDK Worker build inputs contain a linked or non-regular file.');
        await copy(join(path, entry.name));
      }
      return;
    }
    const contents = await readFile(join(sdkRoot, path), { signal });
    const filename = join(context, path);
    await mkdir(dirname(filename), { recursive: true });
    await writeFile(filename, contents, { mode: 0o644 });
    hash.update(JSON.stringify([path, createHash('sha256').update(contents).digest('hex')]));
  }

  for (const path of workerInputs) await copy(path);
  return hash.digest('hex');
}

async function inspect(reference: string, expected: Record<string, string>, signal: AbortSignal, platform?: string) {
  const result = await execute('docker', ['image', 'inspect', reference], { signal, timeout: 10_000 }).catch(error => {
    signal.throwIfAborted();
    if (/No such image|not found/i.test(String(error.stderr))) return undefined;
    throw workerFailure('Docker could not inspect a local Worker. Check access to the local Docker engine.');
  });
  if (!result) return;
  const [image] = JSON.parse(result.stdout) as { Id: string; Os: string; Architecture: string; Config?: { Labels?: Record<string, string> } }[];
  if (platform && `${image?.Os}/${image?.Architecture}` !== platform) return;
  const labels = image?.Config?.Labels;
  if (imageId.test(image?.Id) && Object.entries(expected).every(([key, value]) => labels?.[label + key] === value)) return image.Id;
}

export async function prepareLocalWorker(selection: LocalExecutorSelection,
  { signal = AbortSignal.timeout(workerBuildTimeoutMs), build = true, progress, requiredVersion }: {
    signal?: AbortSignal; build?: boolean; requiredVersion?: string; progress?: (message: string) => void;
  } = {}): Promise<LocalWorker> {
  if (requiredVersion !== undefined) selection = { ...selection, version: requiredVersion };
  const darwin = process.platform === 'darwin';
  if (!darwin && process.platform !== 'linux') throw workerFailure('Local Worker preparation requires Linux or macOS with a local Docker engine.');
  await localDockerSocket(signal).catch(error => {
    signal.throwIfAborted();
    if (error.code === 'LOCAL_WORKER_UNAVAILABLE') throw error;
    throw workerFailure('Could not resolve the same-host Docker socket. Check Docker context and permissions.');
  });
  const context = await mkdtemp(join(tmpdir(), 'anyswarm-worker-'));
  try {
    const reportedPlatform = await execute('docker', ['info', '--format', '{{.OSType}}/{{.Architecture}}'], { signal, timeout: 10_000 })
      .then(({ stdout }) => stdout.trim()).catch(() => {
        signal.throwIfAborted();
        throw workerFailure('Docker is unavailable. Check access to the local Linux Docker engine.');
      });
    const architecture = process.arch === 'x64' ? 'amd64' : process.arch;
    if (!['arm64', 'amd64'].includes(architecture) || ![`linux/${architecture}`,
      `linux/${architecture === 'amd64' ? 'x86_64' : 'aarch64'}`, `linux/${process.arch}`].includes(reportedPlatform)) {
      throw workerFailure(`Docker platform ${reportedPlatform} does not match the native host architecture ${process.arch}.`);
    }
    const platform = darwin ? `linux/${architecture}` : reportedPlatform;
    const sdkDigest = await stageSdk(context, signal);
    const dockerfile = join(context, 'deploy/worker/Dockerfile');
    const nodeImage = /^ARG NODE_IMAGE=(\S+@sha256:[a-f0-9]{64})$/m.exec(await readFile(dockerfile, 'utf8'))?.[1];
    if (darwin && !nodeImage) throw workerFailure('Linux executor preparation requires a pinned Worker Node image.');
    progress?.(`Checking the selected ${selection.kind} installation at ${selection.entry}`);
    const destination = join(context, 'executor');
    const executor = await (darwin ? snapshotLinuxExecutor(selection, destination, { image: nodeImage!, platform, signal })
      : snapshotLocalExecutor(selection, destination, signal)).catch(error => {
      signal.throwIfAborted();
      if (error.code !== 'LOCAL_EXECUTOR_UNAVAILABLE') throw error;
      throw executorFailure(`SDK ${PACKAGE_VERSION}: ${error.message}`);
    });
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([sdkDigest, executor.kind, executor.version, executor.digest, platform])).digest('hex');
    const reference = 'anyswarm-worker-local:' + fingerprint;
    const verifiedLabels = {
      'worker-protocol': WORKER_PROTOCOL,
      'file-protocol': fileProtocol,
      'worker-executors': executor.kind,
      [`${executor.kind}-version`]: executor.version,
      'executor-content': executor.digest,
      'sdk-content': sdkDigest,
      'build-identity': fingerprint,
    };
    const identity = {
      reference, protocol: WORKER_PROTOCOL, executor: executor.kind, version: executor.version,
      executorEntry: executor.entry, executorDigest: executor.digest,
      sdkVersion: PACKAGE_VERSION, sdkDigest, fingerprint,
    };
    const cached = await inspect(reference, verifiedLabels, signal, darwin ? platform : undefined);
    if (cached) {
      progress?.(`Reusing Worker ${reference} (${cached})`);
      return { ...identity, id: cached, source: 'cache' };
    }
    if (!build) throw workerFailure(`Worker ${reference} is missing or differs from its inputs. Run anyswarm setup to build it.`);

    progress?.(`Building Worker ${reference} for SDK ${PACKAGE_VERSION} and ${executor.kind} ${executor.version}`);
    const resultFile = join(context, '.image-id');
    const args = [
      'build', ...(darwin ? ['--platform', platform] : []), '--file', dockerfile, '--tag', reference, '--iidfile', resultFile,
      '--build-arg', `WORKER_EXECUTOR=${executor.kind}`, '--build-arg', `EXECUTOR_VERSION=${executor.version}`,
      '--build-arg', `EXECUTOR_ENTRY=${executor.guestEntry}`,
      ...Object.entries(verifiedLabels).flatMap(([key, value]) => ['--label', `${label}${key}=${value}`]),
      context,
    ];
    const buildDeadline = AbortSignal.timeout(workerBuildTimeoutMs);
    try {
      await execute('docker', args, {
        signal: AbortSignal.any([signal, buildDeadline]), killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (buildDeadline.aborted && (error as NodeJS.ErrnoException).code === 'ABORT_ERR') {
        throw workerFailure(`Docker build for Worker ${reference} timed out after ${workerBuildTimeoutMinutes} minutes. Rerun anyswarm setup to reuse any completed Docker layers.`);
      }
      const cause = String((error as { stderr?: string }).stderr ?? '');
      const diagnostic = cause.split('\n').filter(line => /(?:ERROR:|returned a non-zero code|failed to solve|Unable to|no space left|denied:)/i.test(line)).slice(-1)[0];
      throw workerFailure(`Docker could not build ${reference}.${diagnostic ? ` ${diagnostic.slice(0, 500)}` : ''} Check build dependencies, Docker access and free disk space, then retry.`);
    }
    const built = (await readFile(resultFile, 'utf8')).trim();
    if (!imageId.test(built) || !await inspect(built, verifiedLabels, signal, darwin ? platform : undefined)) {
      throw workerFailure('Docker built a Worker whose identity does not match the SDK and executor materials.');
    }
    return { ...identity, id: built, source: 'build' };
  } finally {
    await rm(context, { recursive: true, force: true }).catch(() => {});
  }
}
