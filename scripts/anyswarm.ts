#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openRecord } from '../src/analysis/index.js';
import { commandCode } from '../src/contracts/commands.js';
import type { Handle, Json, Program, Report, RunRef, SafetyEnvelope } from '../src/contracts/sdk.js';
import type { HostOptions } from '../src/run/options.js';

const usage = `anyswarm run <module> [--input <JSON>] [--request-id <id>] [--record <new-file>]
anyswarm recover <module> --run <id> [--request-id <id>]
anyswarm inspect <record.json>
anyswarm verify <record.json>
anyswarm --version
anyswarm swarm --help

Use a trusted ESM module (.js, .mjs, .ts or .mts) with default Program and named options and limits.
Input defaults to null. Reserve stdout for the CLI report. Recovery requires the original durable deployment.`;

class CliError extends Error {
  constructor(readonly code: string, message: string, readonly exit = 2) {
    super(message);
  }
}

function argumentsFor(command: string, args: string[]) {
  if (!['run', 'recover', 'inspect', 'verify'].includes(command)) {
    throw new CliError('USAGE', 'Unknown command. Run anyswarm --help.');
  }
  const allowed = command === 'run' ? ['input', 'request-id', 'record'] : command === 'recover' ? ['run', 'request-id'] : [];
  try {
    const { positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: Object.fromEntries(allowed.map(name => [name, { type: 'string', multiple: true }])),
    });
    if (positionals.length !== 1 || Object.values(values).some(v => !v || v.length !== 1 || !v[0])) throw Error();
    const runId = values.run?.[0];
    if (command === 'recover' && (!runId || !/^[a-f0-9]{64}$/.test(runId))) throw Error();
    const requestId = values['request-id']?.[0] ?? randomUUID();
    if (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(requestId)) throw Error();
    const input: Json = JSON.parse(values.input?.[0] ?? 'null', (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw Error();
      return value;
    });
    return { path: resolve(positionals[0]), input, requestId, record: values.record?.[0], runId };
  } catch {
    throw new CliError('USAGE', 'Invalid arguments. Run anyswarm --help.');
  }
}

interface Deployment {
  default: Program<Json>;
  options: HostOptions;
  limits: SafetyEnvelope;
}

async function loadDeployment(path: string): Promise<Deployment> {
  if (!/\.(?:m?[jt]s)$/.test(path)) throw new CliError('INVALID_MODULE', 'Expected a JS or TS module.');
  const mod: Deployment = await import(pathToFileURL(path).href).catch(() => {
    throw new CliError('IMPORT_FAILED', 'Unable to load the trusted Program module.', 1);
  });
  if (typeof mod.default?.setup !== 'function' || typeof mod.default.name !== 'string' ||
      !mod.options?.profiles || typeof mod.options.profiles !== 'object' || !mod.limits || typeof mod.limits !== 'object') {
    throw new CliError('INVALID_MODULE', 'Export a default Program and named options and limits.');
  }
  return mod;
}

function complete(report: Report) {
  return report.outcome === 'completed' && report.execution === 'stopped' && report.resources === 'released' &&
    report.artifacts !== 'incomplete' && report.unresolved.length === 0;
}

async function execute(command: string, args: ReturnType<typeof argumentsFor>) {
  const { default: program, options, limits } = await loadDeployment(args.path);
  const { createHost } = await import('../src/run/index.js');
  const host = createHost(options);
  const request = { requestId: args.requestId };
  // Reject unsupported limits and modes before opening the destination or starting any work.
  if (command === 'run') {
    const plan = await host.plan(program, args.input, limits);
    if (!plan.ok) throw new CliError('UNSUPPORTED', 'Check Program limits and deployment mode.');
  }
  const output = args.record ? await open(args.record, 'wx', 0o600).catch(() => {
    throw new CliError('RECORD_UNAVAILABLE', 'Provide a new, writable record path.', 1);
  }) : undefined;

  let handle: Handle | undefined;
  let interrupted = 0;
  function cancel() {
    if (handle) void handle.stop({ requestId: randomUUID() }).catch(() => { process.exitCode = 1; });
  }
  const interrupt = (signal: NodeJS.Signals) => {
    if (interrupted) return;
    interrupted = signal === 'SIGINT' ? 130 : 143;
    cancel();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    if (command === 'recover') {
      const id = args.runId!;
      const run: RunRef = { kind: 'run', run: id, id, generation: 1 };
      const result = await host.recover(run, request);
      if (result.kind === 'pending') {
        console.log(JSON.stringify({ run, unresolved: result.unresolved }));
        return 1;
      }
      if (result.kind === 'terminal') {
        // This is the current cleanup report. A pre-crash archive can be stale or absent.
        console.log(JSON.stringify({ run, report: { ...result.report, result: null }, verification: null }));
        return complete(result.report) ? 0 : 1;
      }
      handle = result.handle;
    } else {
      handle = await host.start(program, args.input, limits, request);
    }
    if (interrupted) cancel();
    if (options.durable) console.error(JSON.stringify({ run: handle.run }));
    await handle.result();
    // Use the public projection. The live result can contain application-private data.
    const bytes = await handle.exportRecord();
    const record = openRecord(bytes);
    const report = record.report();
    const verification = record.verify();
    const result = { run: handle.run, report, verification };
    try {
      await output?.writeFile(bytes);
    } catch {
      console.log(JSON.stringify({ ...result, error: 'RECORD_WRITE_FAILED' }));
      return 1;
    }
    console.log(JSON.stringify(result));
    return complete(report) && verification.verdict !== 'violated' ? 0 : 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    if (interrupted) process.exitCode = interrupted;
    await output?.close();
  }
}

async function main([command, ...args]: string[]) {
  if (!args.length && command === '--version') {
    console.log(JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }
  if (!args.length && (command === '--help' || command === '-h')) {
    console.log(usage);
    return 0;
  }
  if (command === 'swarm') {
    const {swarmCli}=await import('../src/cli/swarm/cli.js');
    const result=await swarmCli(args).catch(error => {
      if (error?.code === 'MISSING_LOGIN')
        throw new CliError('MISSING_LOGIN', 'Sign in with Codex before starting a local team.', 1);
      throw error;
    });
    if(result!==undefined)console.log(JSON.stringify(result));
    return (result as {error?:unknown})?.error ? 1 : 0;
  }
  const options = argumentsFor(command, args);
  if (command === 'inspect' || command === 'verify') {
    const record = openRecord(await readFile(options.path));
    if (command === 'inspect') {
      console.log(JSON.stringify(record.report()));
      return 0;
    }
    const verification = record.verify();
    console.log(JSON.stringify(verification));
    return verification.verdict === 'consistent' ? 0 : 1;
  }
  return execute(command, options);
}

try {
  const code = await main(process.argv.slice(2));
  process.exitCode ??= code;
} catch (error) {
  // Module exceptions and file paths can contain deployment secrets.
  const known = error instanceof CliError;
  console.error(JSON.stringify({
    code: known ? error.code : commandCode(error, 'UNAVAILABLE'),
    message: known ? error.message : 'Unable to complete the command. Check the deployment and input files.',
  }));
  process.exitCode ??= known ? error.exit : 1;
}
