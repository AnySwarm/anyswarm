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

const hasOption = (name: string, value: string) => args.includes(`${name}=${value}`) ||
  args.some((arg, index) => arg === name && args[index + 1] === value);
const hasPrompt = args.some(arg => arg === '--prompt' || arg.startsWith('--prompt='));
const outputsRecords = !hasOption('--mode', 'tui') && (hasPrompt || hasOption('--mode', 'rpc'));

async function importWithDiagnostics<T>(load: () => Promise<T>, useStderr = true): Promise<T> {
  if (!useStderr) return load();
  const stdout = process.stdout.write;
  process.stdout.write = process.stderr.write.bind(process.stderr);
  try { return await load(); } finally { process.stdout.write = stdout; }
}

try {
  let sdkEntry: string;
  try { sdkEntry = createRequire(pathToFileURL(filename)).resolve('@anyswarm/core'); }
  catch { sdkEntry = fileURLToPath(new URL('../src/core/index.js', import.meta.url)); }
  await verifyExportedSdk(filename, resolve(dirname(sdkEntry), '../../..'));
  const source = await importWithDiagnostics(() => import(pathToFileURL(filename).href), outputsRecords);
  if (source.default?.apiVersion === 1 && typeof source.default.run === 'function') {
    const interactiveOnly = source.default.lifetimes?.includes('interactive') && !source.default.lifetimes.includes('task');
    const command = parseAnySwarmCommand(['--harness', filename,
      ...(args.length || interactiveOnly ? args : ['--prompt', 'Run this Harness.'])]);
    if ('help' in command) {
      console.log(command.help);
    } else if (command.command === 'tui') {
      const { runAnySwarmTui } = await import('./anyswarm-tui.js');
      process.exit(await runAnySwarmTui(command, process.cwd()));
    } else if (command.command === 'harness') {
      if (command.configPath) {
        const configPath = resolve(command.configPath);
        const { loadAnySwarmConfig } = await import('../src/core/sandbox/sandbox-connection.js');
        await importWithDiagnostics(() => loadAnySwarmConfig(configPath));
      }
      const { runProjectCommand } = await import('./anyswarm-project.js');
      process.exitCode = await runProjectCommand(command, process.cwd(), {
        onSourceError(error) { console.error(error instanceof Error ? error.stack : String(error)); },
      });
    } else throw new TypeError('Harness arguments must use TUI, foreground or RPC options');
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
}
