import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import type { StateStore } from './common.js';

/** Project only the provider copy. Native commands and session state keep their real paths. */
export function providerProjection(store: StateStore, extra: [string, string][] = []) {
  let account = '';
  try {
    account = userInfo().homedir;
  } catch (error) {
    // Numeric container users need not have a passwd entry.
    if ((error as NodeJS.ErrnoException).code !== 'ERR_SYSTEM_ERROR') throw error;
  }
  const paths = [
    [store.cwd, '.'],
    [store.directory, '~'],
    [process.env.HOME!, '~'],
    [process.env.TMPDIR && process.env.TMPDIR !== '/tmp' ? process.env.TMPDIR : '', '[tmp]'],
    [account, '[account]'],
  ].filter(([path]) => isAbsolute(path) && path.length > 1);
  const replacements = [...paths, ...extra.filter(([key]) => key.length > 1)].sort(
    ([a], [b]) => b.length - a.length,
  );
  return (payload: unknown) =>
    JSON.parse(
      JSON.stringify(payload, (_key, value) => {
        if (typeof value !== 'string') return value;
        for (const [path, alias] of replacements) value = value.replaceAll(path, alias);
        return value;
      }),
    );
}
