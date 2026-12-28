import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { runSingle } from '../../../examples/swarm-program/expressiveness/single.js';
import { runClaimPolicies } from '../../../examples/swarm-program/expressiveness/claims.js';
import type { Packet, Sample } from '../model.js';
import { readStorage } from './storage.js';

function observations(
  values: Record<string, unknown>,
  raw: Record<string, unknown>,
  records: string[] = [],
): Sample {
  return { events: Object.entries(values).map(([key, value]) => ({ key, value })), raw, records };
}

async function single(value: string, directory: string) {
  const result = await runSingle(value, directory);
  const storage = await readStorage(directory, result.report.runId);
  const { report, facts } = result;
  return observations(
    {
      dispatches: facts.filter((f) => f.kind === 'activation.dispatched').length,
      output: storage.changes.map((change) => change.value),
      commitCount: storage.receipts.length,
      selectedChange:
        storage.changes.length === 1 && storage.changes[0].id === (report.result as { changeId: string }).changeId,
      closed: { outcome: report.outcome, released: storage.leases.filter((l) => l.released === 1).length },
    },
    { storage },
    [storage.record],
  );
}
async function policies(directory: string) {
  const runs = await runClaimPolicies(directory);
  const stores = await Promise.all(
    runs.map((result) => readStorage(join(directory, result.policy), result.report.runId)),
  );
  const dispatched = runs.map((r) =>
    r.facts.filter((f) => f.kind === 'activation.dispatched').map((f) => f.actorId),
  );
  const owners = stores.map((s) => s.values.find((v) => v.key === 'holders')!.value as string[]);
  const admissions = stores.map((s, i) =>
    s.receipts.filter(
      (r) => owners[i].includes(String(r.subject)) && (r.request === 'claim' || r.request === 'claim-after-ready'),
    ),
  );
  return observations(
    {
      applicants: dispatched.map((entries) => new Set(entries.slice(0, 4)).size),
      dispatches: dispatched.map((entries) => entries.length),
      first: runs.map((r) => r.first),
      afterReady: runs.map((r) => r.afterReady),
      persistedOwners: owners.map((ids) => new Set(ids).size),
      admissions: admissions.map((receipts) => receipts.length),
    },
    { stores, dispatched, owners, admissions },
    stores.map((s) => s.record),
  );
}

const entries: Record<string, string> = {
  B: 'board',
  L: 'reference/legion/team',
  A: 'reference/agensh/program',
  G: 'reference/compiler/program',
  S: 'reference/scalemas/program',
  R: 'reference/research/program',
  T: 'reference/teams/program',
};
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
async function installation(programs: string[]) {
  const project = process.cwd();
  const packageRoot = join(project, 'node_modules/@anyswarm/core');
  const api = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  const examples = join(project, 'examples/swarm-program/expressiveness');
  const inventory = [];
  for (const group of programs) {
    const file = join(examples, entries[group] + '.js');
    const sdk = join(packageRoot, 'dist', relative(project, file));
    const module = await import(pathToFileURL(file).href);
    inventory.push({
      group,
      exported: Object.keys(module),
      loaded: sha(await readFile(file)),
      installed: sha(await readFile(sdk)),
    });
  }
  const { sources, imports } = JSON.parse(await readFile(join(project, 'module-specifiers.json'), 'utf8')) as {
    sources: string[];
    imports: string[];
  };
  const roots = (await readdir(join(project, 'node_modules'), { recursive: true })).filter((n) =>
    n.endsWith('@anyswarm/core/package.json'),
  );
  const publicOnly =
    imports.length > 0 &&
    imports.every(
      (id) =>
        id.startsWith('@anyswarm/core') && Object.hasOwn(api.exports, '.' + id.slice('@anyswarm/core'.length)),
    );
  return observations(
    {
      programs: inventory.map((m) => m.group),
      installed: inventory.map((m) => m.exported.length > 0 && m.loaded === m.installed),
      sdkRoots: roots.length,
      publicOnly,
    },
    { inventory, roots, imports: [...imports].sort(), exampleFiles: sources },
  );
}

export async function run(packet: Packet): Promise<Sample> {
  const directory = join(packet.work, 'state');
  switch (packet.id) {
    case 'X01':
      return single(String(packet.input.value), directory);
    case 'X02':
      return policies(directory);
    case 'X03':
      return (await import('./platform.js')).platform(packet);
    case 'X04':
      return installation(packet.input.programs as string[]);
    default:
      throw Error('Unknown shared regression');
  }
}
