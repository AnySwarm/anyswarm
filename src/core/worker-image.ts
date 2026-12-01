import { readFileSync } from 'node:fs';
import { selectExecutorDriver } from './sandbox/executor-driver.js';
import type { ExecutorSelection } from './executor-adapter.js';

export const WORKER_PROTOCOL = 'anyswarm-core-v2';
export const WORKER_PI_VERSION = '1.3.0';

function readPackageVersion(): string {
  for (const relative of ['../../package.json', '../../../package.json']) {
    try {
      const parsed = JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as { name?: string; version?: string };
      if (parsed.name === '@anyswarm/anyswarm' && typeof parsed.version === 'string' && parsed.version) {
        return parsed.version;
      }
    } catch {
      // Try the compiled dist/src/core -> package root path next.
    }
  }
  return '0.4.1';
}

export const PACKAGE_VERSION = readPackageVersion();

/** Select the locally prepared Worker for the Runtime's executor. */
export const DEFAULT_WORKER_IMAGE = 'anyswarm-worker-local:default';

export function workerImageFor(executor: ExecutorSelection | string = 'pi'): string {
  const driver = selectExecutorDriver(executor);
  return driver.adapter?.image ?? `anyswarm-worker-local:${driver.kind}${
    typeof executor === 'object' && 'version' in executor ? `-${driver.version}` : ''
  }`;
}

export function localWorkerSelector(image: string) {
  if (image === DEFAULT_WORKER_IMAGE) return {};
  if (typeof image !== 'string') return;
  const match = /^anyswarm-worker-local:(pi|codex)(?:-(\d+\.\d+\.\d+))?$/.exec(image);
  if (match) return { kind: match[1] as 'pi' | 'codex', version: match[2] };
}

export function isOfficialWorkerImage(image: string) {
  return /^ghcr\.io\/(?:luna-shi|anyswarm)\/anyswarm-worker(?=[:@]|$)/i.test(image);
}
