# Open a Run in Trace Viewer

## Replay the included demo

From a built checkout on Linux or WSL with Node.js 22.19 or later, start the built-in Viewer directly. The [included Run](../../test/fixtures/trace-viewer/runs/release-notes/) is ready to view offline and requires no Sandbox or model credentials.

```bash
npm run build
node dist/scripts/anyswarm.js trace --root test/fixtures/trace-viewer/runs --port 8787 --open
```

Open [the demo Run](http://127.0.0.1:8787/#run=release-notes). The synthetic Subagents Run covers about 19 seconds. The Root and Child work in parallel to verify a CSV export change and write a release note. On **Timeline**, scroll over the swimlane to zoom around the cursor, drag or swipe horizontally to pan, or drag the overview minimap window (`W`/`S`/`A`/`D`/`0` shortcuts also navigate the timeline). Under **Collaboration**, select **Inspect handoff** or **Core input admission** on the `result` card and follow the first **Actual model context** link to Root request 5. In **Files & results**, open `release-note.md`. The directory includes the Core lifecycle ledger, Bridge Service calls, all six model exchanges, both Session archives, and the exported note.

## Run from an installed `@anyswarm/core` CLI

The Trace Viewer is bundled directly inside `@anyswarm/core` (`src/trace-viewer/`) with zero extra dependencies:

```bash
npm install -g @anyswarm/core
anyswarm trace /path/to/private/runs --port 8787 --open
```

Open `http://127.0.0.1:8787`. A configured root (passed via `--root <dir>` or as a positional argument) may be a Runtime directory containing `runtime.json` or a parent output directory. The Viewer needs the saved files and Node.js; it can replay them without the executing Harness, Docker, OpenSandbox or model credentials. `--port 0` selects an available port; use the printed URL.

The published npm **0.5.2** requires an explicit, existing root and discovers Runs through `runtime.json`. It can open an empty parent directory, but the browser's Run list needs a manual refresh after a new Run appears. A selected Runtime can receive live updates over SSE.

### Standard Harness and direct SDK output roots

CLI `--output-dir` and `createHarnessSession(..., { outputRoot })` select the standard Harness root. Without an override, that root is `${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs`. A project installation includes its own Viewer:

```bash
./node_modules/.bin/anyswarm trace --root "${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs" --port 8787
```

The Harness saves `<root>/<runId>/project-run.json`; a Runtime created with that Run directory as its output root writes `<root>/<runId>/<runtimeId>/runtime.json` and its adjacent evidence. If the default root is unavailable or inside the captured workspace, the Harness may choose a private temporary root. Use the actual printed replay command, or pass the directory containing the result's `reportPath` as `--root`. An admitted Run that fails before creating a Runtime can still have a project report; in npm 0.5.2, read that file directly.

Direct `createRuntime()` calls require their own explicit `outputDir` and write `<outputDir>/<runtimeId>/`. Use `./node_modules/.bin/anyswarm trace --root <outputDir>` for that program. The standard Harness default does not supply the SDK argument.

### Unreleased source candidate: #360

The source candidate for [#360](https://github.com/AnySwarm/anyswarm/issues/360) adds the behavior below. It is **not part of the published npm 0.5.2 package**.

- Omitting the root selects the standard Harness state directory. A root that does not yet exist is shown as a waiting state, with its actual path visible.
- The visible page polls for Runs about every two seconds, retaining the selected Run, filters, time window and keyboard focus. Failed reads preserve the last successful list and show the error.
- Valid `project-run.json` reports can be opened when no matching Runtime association is confirmed. **Files & results** shows recorded outcome, reason, result, failure, verification, export and cleanup. The gap distinguishes missing or invalid identity, no matching record, conflicting identities, multiple matches and directory mismatches. It does not establish zero Agents, zero cost or successful cleanup; Runtime timelines and metrics are not synthesized from the report. A consistent, unique Runtime association gives an explicit link, and existing report links remain usable after the list shows the associated Runtime.

## Server launch and local browser

Install and start the Viewer on the server that holds the Run files. From the server's Viewer installation directory, run the following command.

```bash
./node_modules/.bin/anyswarm trace --root /path/to/remote/runs --port 8787
```

On the machine where you will open the browser, use SSH to forward the server's loopback port. When the Viewer starts in an SSH session, it prints a forwarding command you can adapt to your SSH destination.

```bash
ssh -N -L 8787:127.0.0.1:8787 user@server
```

Open [the forwarded Viewer](http://127.0.0.1:8787) in your browser. The browser machine needs only an SSH client and a browser. Anyone with access to the loopback listener can view the selected private traces. Use a dedicated Run root and keep the listener behind the SSH connection. Stop the Viewer with Ctrl+C. The Harness continues on its own lifecycle.

## Examples

Built-in examples launched through `anyswarm --harness ...` use the standard Harness root described above, unless `--output-dir` overrides it. Check the actual Run report or replay command rather than inferring a folder from the Harness name.

Standalone example configurations can choose a different `outputDir`: [Notes](../../examples/notes/config.ts) uses `./notes-runs`, [Subagents](../../use-cases/subagents/config.ts) uses `./subagents-runs`, and [Substrate](../../use-cases/substrate/config.ts) uses `./substrate-runs`. Those relative paths are resolved from the program's working directory. For other direct SDK or lower-level Harness calls, use the `outputDir` passed by that program. These standalone settings do not change the standard CLI's Run root.

Service calls appear across Harnesses. Subagents adds caller and destination links backed by the saved evidence. Read the [Architecture chapter](../architecture/06-observability-experiments.md) for the timing and status semantics.

On **Services**, select an operation to open its Events or select an Agent for recorded Profile grants and observed tools and calls. The diagram counts each Service attempt once. Verified spawn and message evidence can identify a receiving Agent. Other calls lead to shared Service endpoints. Handoff evidence remains available in its own cards.

## Find activity in a long Run

The header's **Model / Service / Tool** counts cover the entire Run. They count requests, Service attempts and tool executions once each, including recorded open calls; start and end records are not two calls. Historical Runs without native tool boundaries use archived Session tool results for the Tool count, including results without timestamps. The Events count instead counts raw records.

The Duration timeline shows full-window density when more than 1,000 entries match. Click a bar or zoom in for individual evidence. Each time-range query loads up to 1,000 individual entries from the complete index. **Raw tracks** restores successful tool wrappers with a recorded Service link and keeps the same density coverage. Header counts stay unchanged when the range or Agent filter changes.

Use **Search full Run: names or IDs…** on Timeline to find a tool such as `work_checkout`, a Service operation, an Agent, or a request/operation ID outside the current window. Search results are paged separately from the drawing. Selecting a result loads its time range and opens the original evidence. **Events** uses the same full-Run search and combines it with Agent and type filters before pagination; it shows both the matching count and Run total.

Search is case-insensitive, supports up to 256 characters, and covers names and identities rather than arbitrary prompt or SSE text. A generic Service `invoke` call also indexes its `input.tool` name. Full arguments, model requests and raw responses load only when selected. With **Follow live** enabled, new matching records update the current search page and matching count. Older records without timestamps can still be searched and inspected, but have no invented position on the timeline.

The website's static replay generator, `node website/scripts/build-trace-demo.mjs --root <directory>`, accepts Runs with at most 1,000 timeline intervals and points. It rejects larger Runs before replacing the existing replay bundle. Use the local Viewer for longer Runs, so search and focus can query the complete index while keeping each response bounded.

## Replay the private Pastel Run

Use the saved `output` directory for [EXP-20261125-06](https://github.com/AnySwarm/anyswarm/blob/207be6356c16e5fb60c4b3c5b236d7a98383f991/docs/experiments/EXP-20261125-06-issue199-pastel.md). It contains the original Runtime `4ea6a746-80ee-4d24-b224-82200a55f384` recorded at `67c21218bf6faa24e5f72a5901baf3028d24414a`. Set `PASTEL_RUN_DIR` to that private directory from the experiment evidence.

```bash
./node_modules/.bin/anyswarm trace --root "$PASTEL_RUN_DIR" --port 8787
```

This Run predates native execution tracing. Compare overlapping recorded model request intervals, then open the child handoff, corresponding Root model request, and archived result or file. The separately recorded checks concern the Pastel subtask and its seven reference cases.

The saved Core format is schema 1, Core 0.2.0, with historical `bots` and `botId` fields. The viewer recovers three Agent lanes, 35 model request intervals, two spawn links, four explicit messages, two archived result returns and three Session files. The two children's captured model intervals overlap for 102.262 seconds. The first HSL child message appears in Root model request 15. The saved export includes `delivery/pastel.js` at 4,091 bytes. The independent receipt records seven reference matches and invalid-color rejection.

To check the snapshot identity, calculate this manifest digest from the parent directory of the original Run.

```bash
cd "$(dirname "$PASTEL_RUN_DIR")"
find 4ea6a746-80ee-4d24-b224-82200a55f384 -type f -print0 |
  LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
```

The expected SHA-256 is `b70f92951a44462efcf31ddae036fe6643474a58970c5ee10fa3ffbf8f3fd355`.

![Pastel Run overview with three Agent swimlanes and eight collaboration links](trace-viewer-pastel.png)

The screenshot shortens the Run title and hides the event ledger. It shows the recorded timing and collaboration relationships.

## Inspect and share a position

The Agent inspector keeps Profile/spawn intent, startup prompt parameters and executor observations in separate recorded sections. Model request inspection exposes Responses and Chat fields, native tool schemas and before/after changes with raw-file links. The failed/unknown overview links into the full index. Files and results shows application verification, export state, present/missing artifacts and cleanup receipts independently.

With explicit Harness membership, member lanes aggregate original instances. Click a member to expand its instance lanes, or select **Instances**. Collaboration retains the original UUIDs, known reasons and verified record references. The Messages Harness produces a bounded two-member example through its existing public writer/reader path.

Select **Copy link** in the inspector. The URL restores the active panel, structured member/instance/type filters, time range and selection. Name/ID search text stays in the current browser history entry, so refresh and Back/Forward restore it locally. The receiving browser needs the same Viewer origin and evidence directory, including an SSH forward when used remotely. The Viewer checks the current archive against the recorded SHA-256 when opening a handoff file. A changed or missing file is shown as a gap and the historical acceptance remains visible. Browser Back/Forward and refresh retain the evidence position.
