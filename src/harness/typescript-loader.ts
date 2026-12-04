import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

let installed = false;

/** Enable trusted author TypeScript without changing the author's package scope. */
export function installSourceLoader() {
  if (installed) return;
  installed = true;
  const sdk = new URL('../core/index.js', import.meta.url).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND' &&
            (error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
        if (specifier === '@anyswarm/core') return { url: sdk, shortCircuit: true };
        const source = specifier.startsWith('file:') ? new URL(specifier)
          : context.parentURL?.startsWith('file:') && /^(?:\.{1,2}\/|\/)/.test(specifier)
            ? new URL(specifier, context.parentURL) : undefined;
        if (source && /\.m?js$/.test(source.pathname)) {
          source.pathname = source.pathname.replace(/\.m?js$/, match => match === '.mjs' ? '.mts' : '.ts');
          if (existsSync(source)) return { url: source.href, shortCircuit: true };
        }
        throw error;
      }
    },
    load(url, context, nextLoad) {
      if (!url.startsWith('file:') || !/\.(?:ts|mts)$/.test(new URL(url).pathname)) return nextLoad(url, context);
      const filename = fileURLToPath(url);
      const source = transformAuthorSource(readFileSync(filename, 'utf8'), filename);
      return { format: 'module', source, shortCircuit: true };
    },
  });
}

/** Compile author source without lowering the JavaScript syntax supported by the running Node. */
export function transformAuthorSource(source: string, filename: string): string {
  const { transformSync }: typeof import('@swc/wasm') = require('@swc/wasm');
  // The WASM transformer accepts these options even though its declarations lag the runtime.
  const options = {
    filename,
    isModule: true,
    sourceMaps: 'inline',
    jsc: {
      target: 'esnext',
      parser: { syntax: 'typescript' },
      transform: { verbatimModuleSyntax: true },
    },
    module: { type: 'es6' },
  } as unknown as import('@swc/wasm').Options;
  return transformSync(source, options).code;
}
