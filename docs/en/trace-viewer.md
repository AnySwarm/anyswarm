---
title: Trace Viewer
description: Inspect saved or live multi-agent Runs in a zero-dependency browser UI — zoomable swimlanes, Service handoffs, model contexts, and exported files.
section: CORE BUILDING BLOCKS
order: 8
---

Every `anyswarm` Run writes structured evidence under `outputDir/<runtimeId>/`. The built-in **Trace Viewer** (`anyswarm trace`) lets you inspect completed or live Runs right in your browser with **zero extra frontend dependencies**.

The widget above uses the actual Viewer with the bundled `release-notes` **test fixture**. It is an interactive replay of synthetic records, not a live model session or evidence that a real repository task passed. The preview, Service records and files belong to this same fixture; no research result or exported source Diff is claimed. Try the controls without installing anything:

- **Switch panels cleanly**: use the outer bar above to switch between **Swimlane Timeline**, **Collaboration**, and **Files & Results**, or click **Open full viewer ↗** for the full Run sidebar and raw event ledger.
- **Zoom & pan**: scroll your mouse wheel over the swimlanes to zoom around your cursor, drag the swimlanes or overview minimap to pan, or press `W`/`S` (zoom), `A`/`D` (pan), and `0` (fit).
- **Hover & inspect**: hover any span for live timing and metadata; click any bar to open the slide-over **Evidence Inspector** (**Structured** or **Raw JSON**).

## 1. Launch `anyswarm trace` locally

Point `anyswarm trace` at a parent output directory (auto-discovers all Runs, including new ones) or a single Run folder:

```bash
# Inspect all Runs under ./runs
anyswarm trace --root ./runs --port 8787 --open

# Or pass the directory as a positional argument
anyswarm trace ./runs --port 8787
```

Open `http://127.0.0.1:8787`. Trace Viewer reads only saved files — **no Docker, OpenSandbox, or model keys required** — and live-streams active Runs over SSE.

## 2. Viewing runs on a remote Linux server (SSH)

Because sandboxes run on a Linux host while your browser is usually on a laptop, bind to loopback (`127.0.0.1`) and forward over SSH:

```bash
# On the Linux host
anyswarm trace --root /path/to/runs --port 8787

# On your laptop, reuse your normal SSH destination and options
ssh -N -L 8787:127.0.0.1:8787 user@your-linux-host
```

Then open `http://127.0.0.1:8787` locally. Keep Run traces private behind SSH — they contain prompts, code, and full transcripts.

## 3. What lives inside `outputDir/<runtimeId>/`

| Path | Contents |
| --- | --- |
| `runtime.json` | Effective configuration, Agent summary, and final `CloseReceipt` (`cleanup: complete \| pending`) |
| `evidence.jsonl` | Ordered host lifecycle ledger (spawn, input, settled, interrupt, stop, management) |
| `service-calls.jsonl` | Every Bridge-authenticated Service call with validated input, reply, timing, and errors |
| `service-states.jsonl` | Service export identities, framework export windows, statuses and file references |
| `service-state.<id>.<uuid>.json` | Optional public state exported on close or retirement, plus Service-provided capture facts and display hints |
| `model-trace/` | Raw forwarded Responses or Chat Completions requests and streamed responses from Model Gateway |
| `<agentId>/session/` & `artifacts/` | Archived Pi / Codex native sessions and files collected via `Profile.collect` |
| `harness-report.json` | Business outcome and verification report written by built-in Harness launchers |

Open **Service states** in the Run header or select a Service call to inspect its exported state. The inspector shows export status, instance identity and the framework export window. Service capture time and business revision appear only when the Service supplies them. Missing hooks, failed exports, truncated content and missing files have distinct statuses. The recorded close/retirement snapshot retains its own observation window beside an earlier call. A Service can provide a data-only summary or table, and the original JSON remains available. The persistent Board example supplies a count and an Entries table. [Run the Board example](../../examples/services/persistent-board/README.md).

## 4. Search a long Run

The header's **Model / Service / Tool** counts cover the full Run, even when the timeline displays a smaller range. Each model request, Service attempt or tool execution counts once; its start and end records are not two calls. Historical Runs without native tool boundaries use archived Session tool results, including results without timestamps.

The timeline draws up to 1,000 entries at a time. Pan or zoom to load a different time range. Use **Search full Run: names or IDs…** to find a tool, Service operation, Agent, model name, or request/operation ID anywhere in the Run, then select a result to load its time range and inspect its evidence. In **Events**, the same search combines with Agent and type filters before pagination. The matching count covers all pages.

Search is case-insensitive and limited to names and IDs, including the `input.tool` name inside a generic Service `invoke` call. It does not download or scan full prompts, tool arguments or SSE responses. Select the original record to inspect those bodies. **Follow live** updates active searches when new records arrive. A record without a timestamp remains searchable and inspectable without being assigned an inferred time.

---

**Next:** put the building blocks into practice — start with **[Build Your First SDK Harness](first-harness.md)**, then move on to **[Build a Swarm Harness](build-your-harness.md)**!

## Inspect configuration, failures and shared evidence

Open an Agent to inspect its Profile intent, recorded spawn overrides, resource hashes and executor configuration observations. Each observation links to its original record. Startup evidence remains visible alongside the 100 most recent other configuration records. The startup prompt hash identifies the parameter submitted for that Agent. If the Runtime recorded a local Worker build, the Agent inspector also shows its image ID, executor version and build fingerprint. Saved model requests have their own evidence. Open a model request to see Responses instructions/input or Chat messages, reasoning, tool schemas, actual token-limit fields and before/after differences. Large records show a truncation notice and offer the original file in bounded ranges.

The header keeps application outcome, Runtime state, cleanup and the last recorded activity visible. Expand the failed/unknown list to jump to original evidence across pages and time windows. In **Files & results**, inspect application verification, export status, pending cleanup receipts and artifact availability separately.

When the Harness explicitly supplies member mapping, **Member groups** merges instance activity into stable member lanes. Click a group to expand its instance lanes or switch to **Instances**. **Collaboration** retains original UUIDs, creation/replacement observations, known reasons and evidence. Application-declared publication, reading, adoption and acceptance keep their own fact labels and object versions. Missing evidence appears as a gap.

Use **Copy link** in the inspector to share the selected evidence with its Run, panel, filters and time window. Refresh, Back and Forward restore that position. The recipient needs access to the same Viewer and Run files. Free-text searches stay in your browser history for refresh, Back and Forward. The shared address carries the structured filters and evidence identity. When a handoff file is opened, the Viewer checks its current SHA-256. Missing files and changed versions appear as evidence gaps alongside the historical acceptance.
