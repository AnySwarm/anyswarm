import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

let installed = false;

/** Enable trusted author TypeScript without changing the author's package scope. */
export function installSourceLoader() {
  if (installed) return;
  installed = true;
  // Node 22.19+ supports transformation and inline maps, including enums.
  const transform = stripTypeScriptTypes as unknown as (source: string, options: { mode: 'transform'; sourceMap: true; sourceUrl: string }) => string;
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
      const source = transform(readFileSync(fileURLToPath(url), 'utf8'), {
        mode: 'transform', sourceMap: true, sourceUrl: url,
      });
      return { format: 'module', source, shortCircuit: true };
    },
  });
}
