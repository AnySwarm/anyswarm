---
title: Trace Viewer
description: Inspect saved or live multi-agent Runs in a zero-dependency browser UI — zoomable swimlanes, Service handoffs, model contexts, and exported files.
section: CORE BUILDING BLOCKS
order: 8
---

Every `anyswarm` Run writes structured evidence under `outputDir/<runtimeId>/`. The built-in **Trace Viewer** (`anyswarm trace`) lets you inspect completed or live Runs right in your browser with **zero extra frontend dependencies**.

The widget above is a **real, live Trace Viewer swimlane** backed by the bundled `release-notes` (`Subagents`) Run — try it right here without nested scrolling:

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
| `service-state.<id>.json` | Optional domain state snapshots returned by `exportState()` on close |
| `model-trace/` | Raw forwarded Responses or Chat Completions requests and streamed responses from Model Gateway |
| `<agentId>/session/` & `artifacts/` | Archived Pi / Codex native sessions and files collected via `Profile.collect` |
| `harness-report.json` | Business outcome and verification report written by built-in Harness launchers |

## 4. Search a long Run

The header's **Model / Service / Tool** counts cover the full Run, even when the timeline displays a smaller range. Each model request, Service attempt or tool execution counts once; its start and end records are not two calls. Historical Runs without native tool boundaries use archived Session tool results, including results without timestamps.

The timeline draws up to 1,000 entries at a time. Pan or zoom to load a different time range. Use **Search full Run: names or IDs…** to find a tool, Service operation, Agent, model name, or request/operation ID anywhere in the Run, then select a result to load its time range and inspect its evidence. In **Events**, the same search combines with Agent and type filters before pagination. The matching count covers all pages.

Search is case-insensitive and limited to names and IDs, including the `input.tool` name inside a generic Service `invoke` call. It does not download or scan full prompts, tool arguments or SSE responses. Select the original record to inspect those bodies. **Follow live** updates active searches when new records arrive. A record without a timestamp remains searchable and inspectable without being assigned an inferred time.

---

**Next:** put the building blocks into practice — start with **[Build Your First SDK Harness](first-harness.md)**, then move on to **[Build a Swarm Harness](build-your-harness.md)**!
