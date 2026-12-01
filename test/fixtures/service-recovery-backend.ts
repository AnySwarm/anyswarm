import { claimOpenSandboxBackend as claim, openOpenSandboxBackend } from './core-agent-service-backend.js';
export { openOpenSandboxBackend };
export { createSandbox } from './core-agent-service-backend.js';
export function claimOpenSandboxBackend() {
  const configuration = claim();
  const port = Number(process.env.SERVICE_RECOVERY_PORT);
  return { ...configuration,
    sandbox: { lifecycleBaseUrl: 'http://127.0.0.1:1' },
    callback: { host: '127.0.0.1', port, publicUrl: `http://192.0.2.1:${port}` },
  };
}
