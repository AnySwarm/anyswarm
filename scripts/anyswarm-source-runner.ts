import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { verifyExportedSdk } from './anyswarm-eject.js';
import { installSourceLoader } from '../src/harness/typescript-loader.js';
import { parseAnySwarmCommand } from './anyswarm-arguments.js';

const [, , entry, ...args] = process.argv;
if (!entry) throw new TypeError('A TypeScript or JavaScript entry file is required');
const filename = resolve(entry);
process.argv = [process.execPath, filename, ...args];
installSourceLoader();
try {
  let sdkEntry: string;
  try { sdkEntry = createRequire(pathToFileURL(filename)).resolve('@anyswarm/core'); }
  catch { sdkEntry = fileURLToPath(new URL('../src/core/index.js', import.meta.url)); }
  await verifyExportedSdk(filename, resolve(dirname(sdkEntry), '../../..'));
  const source = await import(pathToFileURL(filename).href);
  if (source.default?.apiVersion === 1 && typeof source.default.run === 'function') {
    const command = parseAnySwarmCommand(['--harness', filename, ...(args.length ? args : ['--prompt', 'Run this Harness.'])]);
    if ('help' in command) console.log(command.help);
    else if (command.command === 'harness') {
      if (command.configPath) {
        const { loadAnySwarmConfig } = await import('../src/core/sandbox/sandbox-connection.js');
        await loadAnySwarmConfig(resolve(command.configPath));
      }
      const { runProjectCommand } = await import('./anyswarm-project.js');
      process.exitCode = await runProjectCommand(command, process.cwd(), {
        onSourceError(error) { console.error(error instanceof Error ? error.stack : String(error)); },
      });
    } else throw new TypeError('Harness arguments must use foreground or RPC options');
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
}
