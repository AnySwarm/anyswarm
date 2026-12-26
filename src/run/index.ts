import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { openRecord } from '../analysis/index.js';
import type { Handle, Host, Plan, SafetyEnvelope, Json, Program, Report, RunRef } from '../contracts/sdk.js';
import { check, failure, fingerprint, identifier } from '../core/supervisor/commands.js';
import { supervise } from '../core/supervisor/index.js';
import { Media } from '../media/index.js';
import type { HostOptions } from './options.js';
export { readOnly } from '../analysis/recorder.js';
export type * from '../contracts/sdk.js';
export type * from './options.js';

const keys: Array<keyof SafetyEnvelope> = [
  'maxMembers',
  'maxActivations',
  'maxConcurrent',
  'maxQueue',
  'maxSubscriptions',
  'maxRedeliveries',
  'deadlineMs',
  'turnMs',
];

function plan<I extends Json>(p: Program<I>, limits: SafetyEnvelope, options: HostOptions): Plan {
  const unsupported = keys.filter(
    k =>
      !Number.isSafeInteger(limits[k]) ||
      limits[k] < (k === 'maxRedeliveries' || k === 'maxSubscriptions' ? 0 : 1) ||
      limits[k] > 2147483647,
  );
  return {
    ok: !unsupported.length && typeof p.setup === 'function',
    unsupported,
    effective: {
      ...limits,
      cleanupMs: options.cleanupMs ?? 2000,
      retention: options.retention ?? 256,
      reconcileMs: options.reconcileMs ?? 100,
      pageItems: 16,
      pageBytes: 65536,
    },
    blindSpots: [
      'Profile and Medium capabilities checked during setup',
      'External effect verification',
      'Provider usage',
    ],
  };
}

/** One host is one trusted deployment and operator namespace. All limits are per Run. */
export function createHost(options: HostOptions): Host {
  for (const n of [options.cleanupMs, options.retention, options.reconcileMs, options.window]) {
    if (n !== undefined) check(Number.isSafeInteger(n) && n > 0 && n <= 2147483647, 'INVALID');
  }
  const namespace = options.directory ? resolve(options.directory) : randomUUID();
  const runs = new Map<string, { hash: string; handle: Handle }>();
  if (options.directory) mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  return {
    async plan(p, _input, limits) {
      return plan(p, limits, options);
    },
    async start(p, input, limits, req) {
      identifier(p.name);
      identifier(req.requestId);
      const id = fingerprint([namespace, 'run', req.requestId]);
      const hash = fingerprint([
        p.name,
        options.version ?? p.setup.toString(),
        p.controller?.toString() ?? null,
        input,
        limits,
      ]);
      const existing = runs.get(id);
      if (existing) {
        check(existing.hash === hash, 'CONFLICT');
        return existing.handle;
      }
      check(plan(p, limits, options).ok, 'INVALID');
      const directory = options.directory && join(namespace, id);
      if (directory) {
        try {
          mkdirSync(directory, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw failure('CONFLICT');
          throw error;
        }
      }
      const run: RunRef = Object.freeze({ kind: 'run', run: id, id, generation: 1 });
      const handle = supervise(options, { ...p }, structuredClone(input), structuredClone(limits), run, directory);
      runs.set(id, { hash, handle });
      return handle;
    },
    async reopenForReview(ref) {
      check(ref.kind === 'run' && ref.id === ref.run && ref.generation === 1 && /^[a-f0-9]{64}$/.test(ref.id));
      const active = runs.get(ref.id)?.handle;
      if (active)
        return Object.freeze({
          run: active.run,
          lookup: active.lookup,
          reconcile: active.reconcile,
          exportRecord: active.exportRecord,
        });
      check(options.directory);
      const path = join(namespace, ref.id, 'media.sqlite');
      check(existsSync(path), 'UNAVAILABLE');
      const run = Object.freeze({ kind: 'run' as const, id: ref.id, run: ref.id, generation: 1 });
      const archive = join(namespace, ref.id, 'record.json');
      function readArchive() {
        // Recheck both artifacts on every access, including after a file replacement.
        const db = new Media({ path, runId: run.id, review: true });
        db.close();
        const bytes = new Uint8Array(readFileSync(archive));
        const reader = openRecord(bytes);
        const report = reader.report();
        check(report.runId === run.id, 'CONFLICT');
        return { bytes, reader, report };
      }
      return {
        run,
        async lookup(key) {
          const db = new Media({ path, runId: run.id, review: true });
          try {
            const status = db.lookup(key, 'requestId' in key ? 'host' : undefined);
            if (!status) throw failure('DENIED');
            return status;
          } finally {
            db.close();
          }
        },
        async exportRecord() {
          check(existsSync(archive), 'UNAVAILABLE');
          return readArchive().bytes;
        },
        async reconcile(): Promise<Report> {
          if (existsSync(archive)) {
            const { reader, report } = readArchive();
            const { verdict } = reader.verify();
            check(verdict !== 'violated', 'CONFLICT');
            if (verdict === 'inconclusive') report.evidence = 'partial';
            return report;
          }
          const db = new Media({ path, runId: run.id, review: true });
          let terminal;
          try {
            terminal = db.terminalChange();
          } finally {
            db.close();
          }
          return {
            runId: run.id,
            outcome: terminal ? 'completed' : 'failed',
            result: terminal ?? null,
            execution: 'unknown',
            resources: 'pending',
            artifacts: 'incomplete',
            evidence: 'partial',
            unresolved: ['interrupted host'],
            usage: { cost: null },
          };
        },
      };
    },
  };
}
