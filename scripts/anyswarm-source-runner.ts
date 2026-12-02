import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installSourceLoader } from '../src/harness/typescript-loader.js';
import { parseAnySwarmCommand } from './anyswarm-arguments.js';

const [, , entry, ...args] = process.argv;
if (!entry) throw new TypeError('A TypeScript or JavaScript entry file is required');
const filename = resolve(entry);
process.argv = [process.execPath, filename, ...args];
installSourceLoader();
try {
  const source = await import(pathToFileURL(filename).href);
  if (source.default?.apiVersion === 1 && typeof source.default.run === 'function') {
    const command = parseAnySwarmCommand(['--harness', filename, ...(args.length ? args : ['--prompt', 'Run this Harness.'])]);
    if ('help' in command) console.log(command.help);
    else if (command.command === 'harness') {
      const { runProjectCommand } = await import('./anyswarm-project.js');
      process.exitCode = await runProjectCommand(command, process.cwd());
    } else throw new TypeError('Harness arguments must use foreground or RPC options');
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
}
