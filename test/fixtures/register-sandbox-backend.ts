import { registerHooks } from 'node:module';

// Resolve from this copy of the fixtures so installed-package probes use their
// own SDK. The facade re-exports createSandbox; the runtime opens the backend.
const facade = new URL('../../src/core/index.js', import.meta.url).href;
const runtime = new URL('../../src/core/runtime.js', import.meta.url).href;

export function registerSandboxBackend(fixture: URL) {
  const url = fixture.href;
  return registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './sandbox/opensandbox-backend.js' &&
          (context.parentURL === facade || context.parentURL === runtime)) {
        return { url, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
}
