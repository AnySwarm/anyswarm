import type { Json } from '@anyswarm/core/build';

/** Public source excerpts pinned before the trial. No member-produced candidate is bundled. */
export const sourceMaterials = [
  {
    "id": "root-current",
    "path": "src/core/index.ts",
    "revision": "40bfb34ecd83adf20f30ae98d29c0b618cac09eb",
    "firstLine": 1,
    "lastLine": 8,
    "text": "// Author-facing Swarm Program API. The focused package entries allow a reader\n// or builder to load without importing any runtime or deployment adapters.\nexport { defineSwarm } from '../build/index.js';\nexport { createHost, readOnly } from '../run/index.js';\nexport { openRecord } from '../analysis/index.js';\nexport type { Agent, AgentPort, Activation, Controller, Grant, Handle, Host, Medium, Program,\n  ReadSide, RecordReader, Report, SafetyEnvelope, Setup, Topic, Wake } from '../contracts/sdk.js';\nexport type { HostOptions } from '../run/options.js';"
  },
  {
    "id": "guide-current",
    "path": "docs/architecture/30-swarm-program.md",
    "revision": "40bfb34ecd83adf20f30ae98d29c0b618cac09eb",
    "firstLine": 6,
    "lastLine": 17,
    "text": "\n| Import | Principal | Responsibility |\n| --- | --- | --- |\n| `@anyswarm/core/build` | Program author | Define a typed setup and optional controller. This entry imports no runtime. |\n| `@anyswarm/core/run` | Deployment and operator | Create a Host, plan, start, supply explicitly permitted input, export, stop and review. Give observers only the frozen `readOnly(handle)` projection. |\n| `@anyswarm/core/analysis` | Offline reader | Decode recorded facts and check the recorded invariants. The module uses no host or adapter imports. |\n| `@anyswarm/core/adapters` | Trusted implementer | Integrate Provider, Executor, Medium and ArtifactSink. Includes local scripts and an explicit JSON tool allowlist. |\n\nThe package root exposes four functions, `defineSwarm`, `createHost`, `readOnly` and `openRecord`. [Deployment and migration](31-program-cutover.md) covers the CLI, operator controls, live preparation and cleanup limits, optional adapters and the package boundary.\n\nTo migrate, split application initialization from continuing policy. Replace application-owned polling and forwarding with named mounts, explicitly versioned topic grants and subscriptions. Register each Profile with a Provider and Executor. Give existing remote services an attached adapter only when their inability to participate in a local transaction is acceptable. Rebuild analysis consumers against a versioned Run record. The [additional patterns](../../examples/swarm-program/patterns.ts) show independent consumers, delegated agents and custom transactions.\n"
  },
  {
    "id": "root-legacy",
    "path": "src/core/index.ts",
    "revision": "0dcde7988b6ddeb242e726fb96bd283f80a2fb19",
    "firstLine": 1,
    "lastLine": 22,
    "text": "// Author-facing Swarm Program API. The focused package entries allow a reader\n// or builder to load without importing any runtime or deployment adapters.\nexport { defineSwarm } from '../build/index.js';\nexport { createHost, readOnly } from '../run/index.js';\nexport { openRecord } from '../analysis/index.js';\nexport type { Agent, AgentPort, Activation, Controller, Grant, Handle, Host, Medium, Program,\n  ReadSide, RecordReader, Report, SafetyEnvelope, Setup, Topic, Wake } from '../contracts/sdk.js';\nexport type { HostOptions } from '../run/options.js';\n\n// The separately deployed sandbox Runtime still serves the bundled applications.\n// Program execution never enters this path.\nexport { createRuntime, recoverRuntime } from './runtime.js';\nexport type * from './session-types.js';\nexport { createHarnessSession } from '../harness/project-harness.js';\nexport type {\n  Harness, HarnessContext, HarnessInput, HarnessInputHandler, HarnessInputPreparation, HarnessJson, HarnessStatusInfo,\n  ProjectHarness, ProjectHarnessContext, ProjectHarnessResult,\n} from '../harness/project-harness.js';\nexport type {\n  HarnessAgentHandler, HarnessAgentReceipt, HarnessAgentRegistration, HarnessAgents, HarnessAnswer,\n  HarnessAnswerReceipt, HarnessCapability, HarnessDescriptor, HarnessEvent, HarnessInputDescriptor,\n  HarnessInputReceipt, HarnessLifetime, HarnessOperation, HarnessPhase, HarnessQuestion, HarnessQuestionKind,"
  },
  {
    "id": "host-plan",
    "path": "src/run/index.ts",
    "revision": "40bfb34ecd83adf20f30ae98d29c0b618cac09eb",
    "firstLine": 18,
    "lastLine": 38,
    "text": "function plan<I extends Json>(p: Program<I>, limits: SafetyEnvelope, options: HostOptions): Plan {\n  const unsupported = limitKeys.filter(\n    k =>\n      !Number.isSafeInteger(limits[k]) ||\n      limits[k] < (k === 'maxRedeliveries' || k === 'maxSubscriptions' ? 0 : 1) ||\n      limits[k] > 2147483647,\n  );\n  const blocked = Boolean(options.durable && p.controller);\n  return {\n    ok: !blocked && !unsupported.length && typeof p.setup === 'function',\n    unsupported: blocked ? [...unsupported, 'controller'] : unsupported,\n    effective: { ...effectiveLimits(limits, options), ...(options.durable ? { durable: true } : {}) },\n    blindSpots: [\n      'Profile and Medium capabilities checked during setup',\n      'External effect verification',\n      'Provider usage',\n      'Process isolation',\n    ],\n  };\n}\n"
  },
  {
    "id": "recovery-eligibility",
    "path": "src/core/recovery/journal.ts",
    "revision": "40bfb34ecd83adf20f30ae98d29c0b618cac09eb",
    "firstLine": 140,
    "lastLine": 157,
    "text": "    this.db.prepare('INSERT OR REPLACE INTO state VALUES(1,?,?)').run(value, fingerprint(value));\n  }\n\n  reserve(ref: Agent, spec: SpawnSpec, operationId: string, profile: Profile) {\n    check(\n      !profile.executor.nonRecoverable &&\n        !profile.artifacts &&\n        (localOnly(profile) || (profile.provider.stopWriters && profile.provider.deployment)),\n      'UNSUPPORTED',\n    );\n    this.image.members.push({\n      ref,\n      spec: structuredClone(spec),\n      operationId,\n      local: localOnly(profile),\n      deployment: profile.provider.deployment,\n    });\n    this.persist();"
  },
  {
    "id": "codex-replay",
    "path": "src/codex/index.ts",
    "revision": "40bfb34ecd83adf20f30ae98d29c0b618cac09eb",
    "firstLine": 52,
    "lastLine": 61,
    "text": "    args: [fileURLToPath(new URL('./worker.js', import.meta.url))],\n    env,\n    graceMs: options.graceMs,\n    stopMs: options.stopMs,\n    maxBytes: options.maxBytes,\n    maxCalls: 4, // changes, lookup, invoke, ack\n  });\n  // A provider may have accepted a turn even if the app-server or Host died.\n  return { ...adapter, nonRecoverable: true };\n}"
  },
  {
    "id": "guide-recovery",
    "path": "docs/en/swarm-program.md",
    "revision": "40bfb34ecd83adf20f30ae98d29c0b618cac09eb",
    "firstLine": 98,
    "lastLine": 106,
    "text": "See the [process specification](../designs/swarm-program/M2a.md) for the line protocol, Codex probe and deployment limits.\n\n### Resume a versioned autonomous Run on one machine\n\nUse `createHost({ profiles, directory, version: 'pipeline-v1', durable: true })` only for a fixed topology. Keep the Run reference and give the replacement Host the same private directory, version, resources and adapters. Call `await replacement.recover(run, { requestId: 'takeover-1' })`. Use the handle for `resumed`, inspect the report for `terminal`, or investigate `pending` without starting a second Run. A busy owner produces `CONFLICT`. No controller, dynamic delegation, external operator input, artifact publication or Codex billing replay is supported in this mode. Use stable business keys for repeated writes. See the [recovery specification and SIGKILL tests](../designs/swarm-program/M2b.md).\n\n### Share model admission between Hosts\n\nImport `createModelGateway` from `@anyswarm/core/gateway`. Create one pool per shared budget, pass its `pool.executor(script, { aliases })` to each participating profile, and expose only `pool.view` to observers. Reconcile uncertain operations with the original provider. A separate process, a direct HTTP call or a CLI outside this pool is outside its limits. The gateway keeps its state in memory, so it cannot join durable recovery. See the [configuration, fault cases and server probe](../designs/swarm-program/M3.md)."
  }
] as const;

export const targetRevision = '40bfb34ecd83adf20f30ae98d29c0b618cac09eb';
export function material(id: string): Json {
  const source = sourceMaterials.find(s => s.id === id);
  if (!source) throw Object.assign(Error('INVALID'), {code:'INVALID'});
  return structuredClone(source);
}
