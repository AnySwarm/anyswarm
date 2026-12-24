import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { FrontierConfiguration } from './demo.js';
import { prepareFrontier } from './prepare.js';

const controller = new AbortController();
const interrupt = (signal: NodeJS.Signals) => {
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  controller.abort();
};
process.on('SIGINT', interrupt).on('SIGTERM', interrupt);
try {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: './frontiercs2-config.ts' },
    check: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: anyswarm run ./prepare-demo.ts [--config ./frontiercs2-config.ts] [--check]');
    console.log('Choose an executor with anyswarm setup, then set a model and a team budget in the shared configuration. --check reports prerequisites without preparing the pinned task or calling a model.');
  } else {
    const { default: configuration } = await import(pathToFileURL(resolve(values.config)).href) as { default: FrontierConfiguration };
    if (!configuration?.frontierStateDir || !configuration.budget || !configuration.sandbox || !configuration.connection) {
      throw new Error('The configuration must default-export frontierDemo({ model, budget, ... }). See frontiercs2-config.ts.');
    }
    const report = await prepareFrontier({ configuration, checkOnly: values.check, signal: controller.signal, progress: console.error });
    for (const row of report.checks) console.error(`${row.ok ? 'OK' : 'ACTION'} ${row.name}: ${row.detail}`);
    console.error('Model inference was not attempted.');
    if (report.ok && !values.check) {
      console.error('Prepared. Use the same configuration with anyswarm run ./project.ts --config <your-config> --prompt "Run the FrontierCS-2 task." --output-dir ./runs');
    }
    console.log(JSON.stringify(report, null, 2));
    process.exitCode ??= report.ok ? 0 : 2;
  }
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(error instanceof Error ? error.message : 'Could not load the FrontierCS-2 configuration.');
    console.error('Check the exported frontiercs2-config.ts and run anyswarm setup or anyswarm doctor for your backend.');
    process.exitCode = 2;
  }
} finally {
  process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
}
