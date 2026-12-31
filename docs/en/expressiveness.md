---
title: Expressiveness examples
description: Run collaboration policies through public Programs, Mediums and configurable native sessions.
section: PROGRAM SDK
order: 8
---

Use the examples to check whether your collaboration rules fit a Program and one or more Mediums. The deterministic runner covers a single member, passive Board, Legion, Git compiler, Agensh handover, ScaleMAS, delegated research and Agent Teams. The [implementation chapter](../architecture/33-expressiveness-examples.md) explains their behavior and evidence boundaries.

**Run the scripts from source.** Use Linux, Git and Node.js 22.19 or newer. The process adapters also need Python 3 and Linux pidfd support. The script examples need no model account.

```sh
npm ci --ignore-scripts
npm run build
npm run examples:expressiveness
npm run test:focus -- 'test/cutover/expressiveness/*.test.ts'
```

**Check an installed candidate.** From that built checkout, pack once, record the archive digest and run the same examples in an empty consumer. These commands do not publish a package. Use the archive for the revision you are reviewing. A historical stable package may expose a different interface.

```sh
(
  set -e
  archive_dir="$(mktemp -d)"
  npm run pack:release -- "$archive_dir" --skip-build
  sha256sum "$archive_dir"/*.tgz
  consumer="$(mktemp -d)"
  cd "$consumer"
  npm install --prefix "$PWD" --offline --omit=dev --ignore-scripts --no-audit --no-fund "$archive_dir"/*.tgz
  node node_modules/@anyswarm/core/dist/examples/swarm-program/expressiveness/index.js
)
```

Each summary reports execution, resource release, Run outcome and record verification. Board deliberately uses an operator stop after its business checks, so its outcome is `cancelled`. A consistent record checks recorded invariants. It does not establish code correctness or useful collaboration by itself.

**Change the rule in the place that owns it.** Keep initial members, grants, continuation and replacement in the Program. Keep domain transitions in a Medium or the external system that already owns them. Agent instructions describe the goal and available operations. A deployment supplies Profiles and resource limits.

| Example | Rule to adapt |
| --- | --- |
| Board | A member chooses when to read and what to publish. No subscription is needed. |
| Legion | Lifecycle control supplies the next input after that member settles and sends one final round. |
| Git compiler | Members claim through Git, preserve peer commits, integrate and release their locks. |
| Agensh | Overlapping intentions remain visible while members negotiate and a new identity takes over public work. |
| ScaleMAS | Publication, search, visit, citation reasons and ranking belong to the knowledge Medium. |
| Research | Lead uses a bounded delegation template, yields while helpers work, then reads their findings. Only a bound investigator can receive a document. |
| Agent Teams | The task Medium guards dependencies and ownership, while the mailbox permits direct peer messages. In the live Program, idle peers resume on changes. |

The claim diagnostic sends the same workload under three Medium definitions. Overlap accepts four first claimants, exclusion accepts one, and an unmet prerequisite accepts none. Once ready, the prerequisite policy permits one owner. Core supplies the trusted caller, request identity and commit checks. The meaning of `claim` belongs to the author.

**Connect a native session to two user operations.** Save the following as `native-board.mjs` in a fresh consumer directory with the reviewed archive installed. Select an absolute, unwrapped Codex executable and your own model route using `ANYSWARM_CODEX_BINARY`, `ANYSWARM_MODEL`, `ANYSWARM_EFFORT`, `ANYSWARM_MODEL_BASE_URL` and `ANYSWARM_MODEL_API_KEY`. The base URL ends in `/v1`. This command uses that account and can incur charges.

The Host projects only the two declared Board operations. The native client can add its own built-in helpers. Tools-only Codex requires a read-only native policy with no shell access. The Host supplies its author identity and checks the current binding on every call. The Controller inspects the business result after the native turn settles. The final check also requires a successful read result after the committed write.

```js
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSwarm, createHost, openRecord } from '@anyswarm/core';
import { localWorktree, sessionProfile } from '@anyswarm/core/sessions';

const required = name => {
  if (!process.env[name]) throw Error('Set ' + name);
  return process.env[name];
};
const directory = await mkdtemp(join(tmpdir(), 'anyswarm-board-'));
const events = [];
const profile = sessionProfile({
  environment: localWorktree({ root: join(directory, 'leases') }),
  settings: {
    backend: 'codex', binary: required('ANYSWARM_CODEX_BINARY'),
    model: required('ANYSWARM_MODEL'), effort: required('ANYSWARM_EFFORT'),
    baseUrl: required('ANYSWARM_MODEL_BASE_URL'), apiKey: required('ANYSWARM_MODEL_API_KEY'),
    workspace: 'tools-only', instructions: 'Call board_write with text hello. Then call board_read. End after reading your entry.',
  },
  tools: [
    { name: 'board_write', description: 'Publish text as the current member.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      target: { medium: 'board', topic: 'state', op: 'write' } },
    { name: 'board_read', description: 'Read current board entries.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      target: { medium: 'board', topic: 'state', op: 'read' } },
  ],
  observe: event => events.push(event),
});
const board = {
  manifest: { write: { topic: 'state', effect: 'write' }, read: { topic: 'state', effect: 'read' } },
  run(tx, action) {
    const entries = tx.get('entries') ?? [];
    if (action.op === 'read') return entries;
    if (typeof action.input?.text !== 'string' || !action.input.text || action.input.text.length > 4096)
      throw Error('INVALID');
    const entry = { author: action.subject, text: action.input.text };
    tx.put('entries', [...entries, entry]);
    return entry;
  },
};
const id = requestId => ({ requestId });
let member, medium;
const program = defineSwarm({
  name: 'native-board',
  async setup(s) {
    medium = await s.mount('board', { adapter: 'board', ownership: 'owned', config: {} }, id('board'));
    member = await s.spawn({ name: 'reader-writer', profile: 'peer' }, id('member'));
    await s.bind(member, medium, [{ topic: 'state', ops: ['read', 'write'] }], { requestId: 'rights', ifVersion: 0 });
    await s.activate(member, 'Publish hello, then read it before finishing.', id('start'));
  },
  async controller(c) {
    const { cursor } = await c.snapshot();
    for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
      if (fact.kind === 'activation.failed') throw Error('Native turn failed');
      if (fact.kind !== 'activation.settled') continue;
      const { value } = await c.invoke(medium, 'read', {}, id('check'));
      if (value.length !== 1 || value[0].author !== member.id || value[0].text !== 'hello') throw Error('Wrong board result');
      await c.finish({ published: 1 }, id('done'));
      return;
    }
  },
});
const host = createHost({ managed: { board }, profiles: { peer: profile } });
const handle = await host.start(program, null, {
  maxMembers: 1, maxConcurrent: 1, maxActivations: 1, maxQueue: 1,
  maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 120000, deadlineMs: 180000,
}, id('run'));
try {
  const report = await handle.result();
  const bytes = await handle.exportRecord();
  await writeFile('native-record.json', bytes, { flag: 'wx', mode: 0o600 });
  const write = events.findIndex(e => e.type === 'result' && e.ok && e.effect === 'committed');
  const read = events.findIndex((e, i) => i > write && e.type === 'call' && e.name === 'board_read');
  const delivered = events.some((e, i) => i > read && e.type === 'result' && e.ok &&
    e.id === events[read]?.id && Array.isArray(e.value) && e.value.some(entry => entry.author === member.id && entry.text === 'hello'));
  if (report.outcome !== 'completed' || write < 0 || read < 0 || !delivered) throw Error('Missing native read-after-write');
  console.log({ outcome: report.outcome, execution: report.execution, resources: report.resources,
    verification: openRecord(bytes).verify().verdict });
} finally {
  await handle.stop(id('close'));
  const report = await handle.result();
  if (report.execution === 'stopped' && report.resources === 'released') await rm(directory, { recursive: true });
}

```

Run `node native-board.mjs`, then `./node_modules/.bin/anyswarm verify native-record.json`. Keep the record private. Choose a new output filename or a fresh directory on subsequent runs. The code removes its private lease directory only after execution has stopped and resources have been released. Inspect retained state if either remains unresolved.

**Choose backend and environment independently.** `sessionProfile` supplies the Executor. Its `environment` supplies the Provider and executes native commands. Select `backend`, `model`, `effort` and the matching native entry point in deployment configuration. There is no automatic backend fallback.

| Backend | Deployment dependency | Session mode |
| --- | --- | --- |
| `codex` | An absolute native executable in `binary` | Tools only or writable |
| `pi` | The installed Pi SDK entry in `module` | Tools only or writable |
| `dsh` | The matching DSH executable in `binary` | Tools only or writable |
| `freehand` | The matching FreeHand executable in `binary` | Writable, with the declared operations available through the ACP MCP bridge |

These clients are explicit deployment dependencies. Core does not install them. FreeHand's current adapter uses its native shell to reach the scoped MCP bridge and rejects tools-only mode. Match the executable or module to the selected backend. Do not retain a Codex binary setting when changing to DSH or FreeHand.

The Agensh example stores context entries individually. For older public results, pass the returned `older` value as `before` to `context_inspect`. For older private messages, pass the first message ID as `before` to `context_inbox` until the result is empty. The latest handoff stays visible in the first public page.

`localWorktree({ root })` creates private local directories for trusted processes. Supply `repository` and optionally `revision` for Git worktrees. It provides no operating-system confinement. To change placement, choose `dockerEnvironment` with a prepared immutable image and internal network, or `openSandboxEnvironment` with your service, image and allowed egress. Build the worker and relay from the same SDK archive and include the selected native client. The host requires relay protocol version 2 before execution. The relay uses ordered requests to reject delayed starts and stops. Each remote member has its own resource and persistent workspace across activations. Stop writers, collect artifacts and confirm release. See the [deployment manual](../architecture/35-execution-environments.md) for the supported boundaries.

**Read evidence at its actual scope.** The default runner scripts every decision and deliberately arranges some conflicts. Its passing assertions prove those mechanisms at the tested sizes. A real model trial must additionally show the native session, actual calls and replies, another member's delivered version, a subsequent action that uses it, an independently checked result, and cleanup. Mark an event that never happened as unobserved. Sessions are not eligible for automatic durable Host replay. Formal experiment resources and evidence follow the [experiment workflow](../workflows/experiment.md).

For long ProgramBench tasks, the [independent evaluator](../architecture/36-expressiveness-verification.md) collects the benchmark tests separately from member self-tests. It reports the full score alongside business checks and adoption evidence. When a checker changes, preserve the original verdict and compare the frozen source archives byte for byte before reporting a separate offline assessment.

## Check reference behavior

Use the [reference comparison guide](../../benchmarks/fidelity/README.md) on a
built Linux checkout with Node 24. The original examples above retain their
small tasks. For example, the independent Board loop continues at turn end,
while the additional Legion team waits for its timer or a qualifying wake.
Its four private checkouts publish to one main branch.

```sh
npm run fidelity -- list --check-spec docs/designs/swarm-program/M1.5.md
npm run fidelity -- doctor --offline
npm run test:focus -- 'test/cutover/fidelity/*.test.ts'
```

These steps require no model credential. The [reference Programs](../../examples/swarm-program/expressiveness/reference)
separate policy, tools and role configuration from deployment. Start with the
[implementation manual](../architecture/37-reference-fidelity.md) to choose
the right comparison. The full checks also require pinned upstream dependencies
and real local services. The live plan is separate and never starts inference.

The [reference checks](../architecture/37-reference-fidelity.md) also cover failure paths.
Observe an exact turn before replacing a member. Keep uncertain mailbox sends
pending and inspect the recipient request separately. Validate a Lead's delivered
answer against its reviewed sources. For managed data, the ScaleMAS and Research
examples stage drafts until commit. These checks use controlled replies.
They give no new evidence of model quality.
