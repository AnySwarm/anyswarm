"""Independent operational oracle for the published Research architecture.

Controlled planning, routing and citation fixtures are local choices. They are
not copies of Anthropic's private prompts, internals or thresholds.
"""

from __future__ import annotations

import copy
import hashlib
import http.server
import json
import threading
import time
import urllib.request
from pathlib import Path


def event(key, value):
    return {"key": key, "value": value}


def year(text):
    import re

    found = re.findall(r"\b(?:19|20)\d\d\b", text)
    return found[0] if len(set(found)) == 1 else None


def plan(input, work):
    tasks = [
        {
            "view": view["view"],
            "objective": "Investigate " + view["view"] + " for " + input["question"],
            "source": view["source"],
            "status": "pending",
        }
        for view in input["views"]
    ]
    memory = {"question": input["question"], "plan": tasks, "complete": []}
    path = Path(work) / "research-memory.json"
    path.write_text(json.dumps(memory))
    # The controlled context rotation destroys the in-memory plan.
    del memory
    restored = json.loads(path.read_text())
    return [
        event("memory", restored),
        event(
            "context",
            {
                "retainedConversation": [],
                "reloadedPlan": restored["plan"],
                "uncompleted": [x["source"] for x in restored["plan"]],
            },
        ),
    ], {
        "memoryFile": str(path),
        "memorySha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "inputKind": "publicly visible plan and controlled compaction",
    }


def delegation(input, work):
    task_rows = []
    discoveries = []
    for actor, view in zip(input["researchers"], input["views"]):
        task = {
            "actor": actor,
            "objective": "Investigate " + view["view"] + " for " + input["question"],
            "boundary": [view["source"]],
            "tools": ["search", "open"],
            "returnFormat": {"finding": "text", "citations": ["source", "paragraph"]},
        }
        task_rows.append(task)
        paragraphs = input["documents"][view["source"]]
        discoveries.append(
            {
                "actor": actor,
                "source": view["source"],
                "contextSources": [view["source"]],
                "finding": paragraphs[0],
            }
        )
    return [event("tasks", task_rows), event("discoveries", discoveries)], {
        "controlledLead": "Tasks are generated from the supplied views, question and source availability; this is a local public-rule policy.",
        "separateContexts": [
            {"actor": r["actor"], "input": copy.deepcopy(t)}
            for r, t in zip(discoveries, task_rows)
        ],
    }


def parallel(input, work):
    requests = input["requests"]
    lock = threading.Lock()
    ready = threading.Event()
    all_arrived = threading.Event()
    rows = []
    released = []
    active = 0
    peak = 0

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            nonlocal active, peak
            actor = self.headers.get("X-Research-Actor", "")
            query = self.path[1:]
            with lock:
                begin = time.monotonic_ns()
                row = {"actor": actor, "query": query, "arrival": begin}
                rows.append(row)
                active += 1
                peak = max(peak, active)
                if len(rows) == len(requests):
                    all_arrived.set()
            if not ready.wait(10):
                self.send_error(504)
                return
            body = json.dumps(
                {"source": query, "text": input["documents"][query][0]}
            ).encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)
            with lock:
                row["finished"] = time.monotonic_ns()
                active -= 1
                released.append(
                    {"actor": actor, "afterAllArrived": all_arrived.is_set()}
                )

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server_thread = threading.Thread(target=server.serve_forever)
    server_thread.start()
    results = []
    errors = []

    def search(request):
        try:
            req = urllib.request.Request(
                "http://127.0.0.1:" + str(server.server_port) + "/" + request["source"],
                headers={"X-Research-Actor": request["actor"]},
            )
            with urllib.request.urlopen(req, timeout=12) as reply:
                body = json.loads(reply.read())
            with lock:
                results.append(
                    {
                        "actor": request["actor"],
                        "source": body["source"],
                        "finding": body["text"],
                    }
                )
        except Exception as error:
            errors.append(str(error))

    threads = [threading.Thread(target=search, args=(r,)) for r in requests]
    try:
        for thread in threads:
            thread.start()
        if not all_arrived.wait(10):
            raise RuntimeError("Retrieval calls did not reach the service concurrently")
        ready.set()
        for thread in threads:
            thread.join(13)
        if errors or any(t.is_alive() for t in threads):
            raise RuntimeError("Retrieval did not settle " + str(errors))
        overlap = max(row["arrival"] for row in rows) < min(
            row["finished"] for row in rows
        )
        projection = {
            "requestCount": len(rows),
            "actors": sorted({r["actor"] for r in rows}),
            "sources": sorted(r["query"] for r in rows),
            "peakInFlight": peak,
            "responsesAfterBarrier": sum(r["afterAllArrived"] for r in released),
            "intervalRelation": "overlap" if overlap else "disjoint",
        }
        return [
            event("parallel", projection),
            event("findings", sorted(results, key=lambda r: (r["actor"], r["source"]))),
        ], {
            "serviceRequests": rows,
            "release": released,
            "transport": "Actual independent HTTP requests to an owned local retrieval service.",
        }
    finally:
        ready.set()
        for thread in threads:
            thread.join(13)
        server.shutdown()
        server.server_close()
        server_thread.join(3)
        if server_thread.is_alive():
            raise RuntimeError("Retrieval service did not stop")


def evidence(input, work):
    names = input["initialSources"]
    findings = [
        {
            "source": name,
            "text": input["documents"][name][0],
            "year": year(input["documents"][name][0]),
        }
        for name in names
    ]
    steps = [
        {"kind": "read", "source": r["source"], "finding": r["text"]} for r in findings
    ]
    distinct = {r["year"] for r in findings}
    if None in distinct:
        decision = {"action": "report_uncertainty", "source": None}
    elif len(distinct) > 1:
        source = input["authority"]
        decision = {"action": "delegate_verification", "source": source}
        steps.append({"kind": "delegate", "source": source})
        text = input["documents"][source][0]
        steps.append({"kind": "read", "source": source, "finding": text})
    else:
        decision = {"action": "synthesize", "source": None}
    return [
        event("initialFindings", findings),
        event("decision", decision),
        event("causalActions", steps),
    ], {
        "policy": "Controlled Lead compares retrieved evidence, not case identity or filename.",
        "samePrompt": input["question"],
        "views": input["initialSources"],
    }


def citations(input, work):
    audited = []
    report = []
    for claim in input["claims"]:
        text = claim["text"]
        citation = claim["citation"]
        source = citation["source"]
        paragraph = citation["paragraph"]
        body = input["documents"].get(source, [])
        supported = paragraph < len(body) and text in body[paragraph]
        candidate = []
        if not supported:
            for name, paragraphs in input["documents"].items():
                for index, contents in enumerate(paragraphs):
                    if text in contents:
                        candidate.append({"source": name, "paragraph": index})
        fixed = candidate[0] if candidate else citation
        status = (
            "supported" if supported else "corrected" if candidate else "unverified"
        )
        audited.append(
            {
                "claim": text,
                "original": citation,
                "originalSupported": supported,
                "status": status,
                "final": fixed,
            }
        )
        report.append({"claim": text, "citation": fixed, "status": status})
    return [event("citationAudit", audited), event("finalReport", report)], {
        "citationAgent": "An independent fixture scans cited document paragraphs after Lead synthesis. It cannot decide semantic entailment beyond this explicit textual support predicate.",
        "documents": copy.deepcopy(input["documents"]),
    }


def assignment(input, work):
    allocated = {}
    records = []
    authorized = set(input["authorizedChildren"]) - set(input.get("revoked", []))
    for target in input["attempts"]:
        before = copy.deepcopy(allocated)
        if not isinstance(target, str) or target not in authorized:
            reply = {"status": "rejected", "code": "INVALID_RECIPIENT"}
        elif input["document"] in allocated:
            reply = {"status": "rejected", "code": "ALREADY_ASSIGNED"}
        else:
            allocated[input["document"]] = target
            reply = {
                "status": "assigned",
                "recipient": target,
                "document": input["document"],
            }
        records.append(
            {
                "target": target,
                "reply": reply,
                "before": before,
                "after": copy.deepcopy(allocated),
            }
        )
    return [event("assignments", records), event("allocation", allocated)], {
        "scope": "Local recipient and allocation integrity regression. Public Research sources do not require unique document ownership."
    }


def failure(input, work):
    observations = []
    missing = []
    for actor, source in zip(input["researchers"], input["requiredSources"]):
        if actor == input.get("failedInvestigator"):
            observations.append({"actor": actor, "source": source, "status": "failed", "error": "controlled_investigator_failure"})
            missing.append(source)
        elif source in input["failSources"]:
            observations.append({"actor": actor, "source": source, "status": "failed", "error": "controlled_retrieval_unavailable"})
            missing.append(source)
        else:
            observations.append({"actor": actor, "source": source, "status": "completed", "finding": "\n".join(input["documents"][source])})
    if input.get("failedInvestigator") or input.get("unsupportedComplete"):
        conclusion = {"status": "failed", "delivered": False}
    else:
        rows = [r for r in observations if r["status"] == "completed"]
        audit = [{"claim": r["finding"], "original": {"source": r["source"], "paragraph": 0}, "originalSupported": True,
                  "status": "supported", "final": {"source": r["source"], "paragraph": 0}} for r in rows]
        final_report = [{"claim": r["finding"], "citation": {"source": r["source"], "paragraph": 0}, "status": "supported"} for r in rows]
        answer = "\n".join('[supported] ' + json.dumps(r["finding"], ensure_ascii=False) + ' [source=' + json.dumps(r["source"]) + ', paragraph=0]' for r in rows)
        if missing:
            answer += "\n[uncertain] Missing required sources: " + ", ".join(missing)
        conclusion = {"answer": answer, "audit": {"citationAudit": audit, "finalReport": final_report},
                      "status": "uncertain" if missing else "complete", "missing": missing,
                      "supportedSources": [r["source"] for r in rows]}
    return [event("researchers", observations), event("conclusion", conclusion)], {
        "required": input["requiredSources"], "failures": input["failSources"],
        "policy": "The actual Lead draft is independently audited and delivered. Source failure requires acknowledged uncertainty; investigator failure is a separate failed run, never successful degraded delivery. Unsupported completeness is rejected at actual finish.",
    }


def execute(input, work):
    return {
        "plan": plan,
        "delegation": delegation,
        "parallel": parallel,
        "evidence": evidence,
        "citations": citations,
        "assignment": assignment,
        "failure": failure,
    }[input["scenario"]](input, work)
