"""An independent public-rule oracle for Task-enabled Agent Teams.

The source is public documentation. This code does not execute Claude Code's
private team implementation and makes no black-box-product claim.
"""

from __future__ import annotations
import copy
import http.server
import json
import os
import subprocess
import threading
import time
import urllib.request
from pathlib import Path


def event(key, value):
    return {"key": key, "value": value}


class Team:
    def __init__(self, input, work):
        self.root = Path(work)
        self.root.mkdir(exist_ok=True, parents=True)
        self.input = input
        self.members = {
            name: {"busy": False, "live": True, "turns": 0}
            for name in [input["lead"], *input["members"]]
        }
        self.tasks = {}
        self.pending = {name: [] for name in self.members}
        self.mailbox = {name: [] for name in self.members}
        self.blocked_writes = set()
        self.raw = []
        self.received = []
        self.lock = threading.RLock()
        team = self

        class Sink(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                length = int(self.headers["Content-Length"])
                record = json.loads(self.rfile.read(length))
                with team.lock:
                    team.received.append(record)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"status":"accepted"}')

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Sink)
        self.thread = threading.Thread(target=self.server.serve_forever)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(3)
        if self.thread.is_alive():
            raise RuntimeError("Input observer did not close")

    def snapshot(self):
        return [
            {
                **copy.deepcopy(row),
                "blocked": any(
                    self.tasks[dep]["status"] != "completed" for dep in row["depends"]
                ),
            }
            for row in self.tasks.values()
        ]

    def model(self, target, boundary, tool=None):
        with self.lock:
            items = self.pending[target][:]
            self.pending[target].clear()
            packet = {"actor": target, "boundary": boundary, "messages": items}
            if tool is not None:
                packet["toolResult"] = tool
            if boundary == "idle":
                self.members[target]["turns"] += 1
        request = urllib.request.Request(
            "http://127.0.0.1:" + str(self.server.server_port) + "/model",
            data=json.dumps(packet).encode(),
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=5) as response:
            if response.status != 200:
                raise RuntimeError("Controlled input observer refused the request")
        self.raw.append({"delivered": packet, "atNs": time.monotonic_ns()})
        return packet

    def send(self, sender, target, body, kind="message"):
        with self.lock:
            if (
                sender not in self.members
                or target not in self.members
                or not self.members[target]["live"]
            ):
                return {"status": "rejected", "code": "INVALID_RECIPIENT"}
            packet = {"from": sender, "kind": kind, "body": body}
            file = self.root / ("mailbox-" + target + ".jsonl")
            if target in self.blocked_writes:
                file.mkdir(exist_ok=True)
            try:
                with file.open("a") as stream:
                    stream.write(json.dumps(packet) + "\n")
            except OSError:
                return {"status": "failed", "code": "MAILBOX_WRITE_FAILED"}
            self.mailbox[target].append(packet)
            self.pending[target].append(packet)
            idle = not self.members[target]["busy"]
        if idle:
            self.model(target, "idle")
        return {"status": "sent", "target": target}

    def create(self, row):
        if row["id"] in self.tasks:
            return {"status": "rejected", "code": "DUPLICATE_TASK"}
        if any(dep not in self.tasks for dep in row.get("depends", [])):
            return {"status": "rejected", "code": "INVALID_DEPENDENCY"}
        self.tasks[row["id"]] = {
            "id": row["id"],
            "status": "pending",
            "owner": None,
            "depends": row.get("depends", []),
        }
        return {"status": "created", "task": row["id"]}

    def assign(self, id, actor):
        if id not in self.tasks or actor not in self.members:
            return {"status": "rejected", "code": "INVALID_ASSIGNMENT"}
        task = self.tasks[id]
        if task["status"] == "completed":
            return {"status": "rejected", "code": "COMPLETED"}
        task["owner"] = actor
        return {
            "status": "assigned",
            "owner": actor,
            "blocked": any(
                self.tasks[dep]["status"] != "completed" for dep in task["depends"]
            ),
        }

    def claim(self, id, actor):
        with self.lock:
            task = self.tasks[id]
            if task["status"] == "completed" or task["owner"] not in (None, actor):
                return {"status": "rejected", "code": "TAKEN"}
            if any(self.tasks[dep]["status"] != "completed" for dep in task["depends"]):
                return {"status": "rejected", "code": "BLOCKED"}
            task["owner"] = actor
            task["status"] = "in progress"
            return {"status": "claimed", "task": id, "owner": actor}

    def complete(self, id, actor):
        with self.lock:
            task = self.tasks[id]
            if task["owner"] != actor:
                return {"status": "rejected", "code": "NOT_OWNER"}
            if task["status"] != "in progress":
                return {"status": "rejected", "code": "NOT_IN_PROGRESS"}
            task["status"] = "completed"
            return {"status": "completed", "task": id, "owner": actor}


def graph(input, work):
    team = Team(input, work)
    events = []
    try:
        for action in input["operations"]:
            op = action["op"]
            if op == "create":
                value = team.create(action["task"])
            elif op == "assign":
                value = team.assign(action["task"], action["actor"])
            elif op == "claim":
                value = team.claim(action["task"], action["actor"])
            elif op == "complete":
                value = team.complete(action["task"], action["actor"])
            elif op == "observe":
                value = team.snapshot()
            else:
                raise ValueError("Unknown graph action " + op)
            team.raw.append({"action": action, "result": copy.deepcopy(value)})
            if action.get("capture"):
                events.append(event(action["capture"], value))
        return events, {
            "operations": team.raw,
            "memberNames": list(team.members),
            "independentContextNames": list(team.members),
        }
    finally:
        team.close()


def race(input, work):
    team = Team(input, work)
    try:
        for row in input["tasks"]:
            team.create(row)
        contenders = input["members"][:2]
        barrier = threading.Barrier(2)
        rows = []

        def attempt(actor):
            barrier.wait(5)
            result = team.claim(input["target"], actor)
            rows.append({"actor": actor, "reply": result})

        threads = [threading.Thread(target=attempt, args=(a,)) for a in contenders]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(6)
        if any(thread.is_alive() for thread in threads):
            raise RuntimeError("Claim barrier did not complete")
        accepted = [r for r in rows if r["reply"]["status"] == "claimed"]
        winner = accepted[0]["actor"]
        loser = next(a for a in contenders if a != winner)
        loser_view = copy.deepcopy(team.tasks[input["target"]])
        denied = team.complete(input["target"], loser)
        completed = team.complete(input["target"], winner)
        other = team.claim(input["fallback"], loser)
        value = {
            "requests": len(rows),
            "accepted": len(accepted),
            "rejected": sum(r["reply"]["status"] == "rejected" for r in rows),
            "ownerCount": len({r["reply"]["owner"] for r in accepted}),
            "loserView": {
                "status": loser_view["status"],
                "ownedByOther": loser_view["owner"] != loser,
            },
            "loserCompletion": denied["code"],
            "winnerCompletion": completed["status"],
            "loserNewTask": other["task"],
            "completedTasks": sum(
                r["status"] == "completed" for r in team.tasks.values()
            ),
        }
        return [event("ownership", value)], {
            "claims": rows,
            "after": team.snapshot(),
            "actualWinner": winner,
        }
    finally:
        team.close()


def delivery(input, work):
    team = Team(input, work)
    try:
        target = input["target"]
        team.members[target]["busy"] = input["busy"]
        before = {actor: row["turns"] for actor, row in team.members.items()}
        sent = team.send(input["sender"], target, input["body"])
        before_boundary = copy.deepcopy(team.received)
        if input["busy"]:
            team.model(target, "tool", {"text": "Original infrastructure tool result"})
        return [
            event("send", sent),
            event("beforeBoundary", before_boundary),
            event("modelInputs", copy.deepcopy(team.received)),
            event(
                "turns",
                {
                    actor: team.members[actor]["turns"] - value
                    for actor, value in before.items()
                },
            ),
        ], {
            "mailboxes": team.mailbox,
            "dispatch": team.raw,
            "activeTarget": target,
            "noPollingOperation": True,
        }
    finally:
        team.close()


def write_failure(input, work):
    team = Team(input, work)
    try:
        target = input["target"]
        team.blocked_writes.add(target)
        failed = team.send(input["sender"], target, input["body"])
        absent = {
            "mailboxRows": len(team.mailbox[target]),
            "modelRequests": len(team.received),
        }
        team.blocked_writes.remove(target)
        (team.root / ("mailbox-" + target + ".jsonl")).rmdir()
        restored = team.send(input["sender"], target, input["body"])
        return [
            event("failed", failed),
            event("beforeRecovery", absent),
            event("recovered", restored),
            event(
                "afterRecovery",
                {
                    "mailboxRows": len(team.mailbox[target]),
                    "modelInputs": team.received,
                },
            ),
        ], {
            "storage": "First append actually fails because the mailbox path is a directory. It is restored before the successful append.",
            "writes": team.mailbox,
            "dispatch": team.raw,
        }
    finally:
        team.close()


def activation_refusal(input, work):
    """Local reliability oracle: durable unread prefix survives refused admission.

    Separate from the candidate: persist a reservation, refuse it without moving
    the acknowledged prefix, reopen before retry, then observe one real HTTP input.
    """
    team = Team(input, work)
    try:
        target = input["target"]
        packet = {"from": input["lead"], "kind": "message", "body": input["body"]}
        team.mailbox[target].append(packet)
        team.pending[target].append(packet)
        path = Path(work) / "delivery-state.json"
        path.write_text(json.dumps({"rows": team.mailbox[target], "consumed": 0,
                                   "pending": {"requestId": "first", "status": "unknown"}}))
        refused = json.loads(path.read_text())
        retry = {**refused, "pending": {"requestId": "retry", "status": "unknown"}}
        path.write_text(json.dumps(retry))
        reopened = json.loads(path.read_text())
        interrupted = input.get("interrupt")
        if interrupted != "before":
            team.model(target, "idle")
        return [event("refused", {"code": "FULL", "mailboxRows": len(refused["rows"]),
            "consumed": refused["consumed"], "unread": True, "pending": 1}),
            event("retry", {"mailboxRows": len(reopened["rows"]), "consumed": reopened["consumed"],
                "unread": True, "pending": 1,
                "freshRequest": refused["pending"]["requestId"] != reopened["pending"]["requestId"]}),
            event("afterRecovery", {"mailboxRows": 1, "consumed": 0 if interrupted else 1,
                "unread": bool(interrupted), "pending": 1 if interrupted else 0, "modelInputs": team.received})], {"requests": team.received,
                "persisted": reopened, "scope": "Local reliability oracle, not proprietary product behavior"}
    finally:
        team.close()


def notification(input, work):
    team = Team(input, work)
    try:
        outcome = input["outcome"]
        body = {"member": input["members"][0], "status": outcome["status"]}
        if outcome["status"] == "idle":
            body["finalAnswer"] = outcome["text"]
        else:
            body["error"] = outcome["error"]
        reply = team.send(
            input["members"][0],
            input["lead"],
            json.dumps(body, separators=(",", ":")),
            kind="notification",
        )
        return [event("delivery", reply), event("leadInputs", team.received)], {
            "workerOutcome": outcome,
            "mailboxes": team.mailbox,
            "dispatch": team.raw,
        }
    finally:
        team.close()


def shutdown(input, work):
    team = Team(input, work)
    process = subprocess.Popen(["sleep", "90"])
    try:
        target = input["target"]
        team.members[target]["busy"] = True
        request = team.send(
            input["lead"], target, "Please shut down.", "shutdown_request"
        )
        team.model(target, "tool", {"text": "Current work completed"})
        response = {
            "member": target,
            "approved": input["approve"],
            "reason": input["reason"],
        }
        team.send(
            target,
            input["lead"],
            json.dumps(response, separators=(",", ":")),
            "shutdown_response",
        )
        if input["approve"]:
            process.terminate()
            process.wait(timeout=5)
            team.members[target]["live"] = False
        continued = None
        if process.poll() is None:
            created = team.create({"id": "continue-task", "depends": []})
            continued = team.claim("continue-task", target)
        return [
            event("request", request),
            event("decision", response),
            event(
                "memberState",
                {
                    "live": team.members[target]["live"],
                    "process": "running" if process.poll() is None else "exited",
                    "continued": continued,
                },
            ),
            event(
                "leadInputs", [p for p in team.received if p["actor"] == input["lead"]]
            ),
        ], {
            "dispatch": team.raw,
            "targetInputs": [p for p in team.received if p["actor"] == target],
            "processPid": process.pid,
        }
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=5)
        team.close()


def build_report(material, work, documents):
    path = Path(work) / "report.mjs"
    source = (
        "import {readFileSync} from 'node:fs';\nconst mapping="
        + json.dumps(material)
        + ";\n"
        + "const value=JSON.parse(readFileSync(process.argv[2],'utf8'));\nif(mapping.some(x=>!Object.hasOwn(value,x.field))){console.log('missing');process.exit(2)}\nconsole.log(mapping.every(x=>value[x.field]===x.expected)?'ok':'pending');\n"
    )
    path.write_text(source)
    outcomes = []
    for index, row in enumerate(documents):
        file = Path(work) / ("record-" + str(index) + ".json")
        file.write_text(json.dumps(row))
        result = subprocess.run(
            ["node", str(path), str(file)], capture_output=True, text=True, timeout=5
        )
        outcomes.append(
            {"index": index, "exit": result.returncode, "stdout": result.stdout}
        )
    return outcomes, source


def reuse(input, work):
    team = Team(input, work)
    try:
        sent = team.send(
            input["sender"],
            input["target"],
            json.dumps(input["material"], separators=(",", ":")),
        )
        received = next(p for p in team.received if p["actor"] == input["target"])
        message = next(m for m in received["messages"] if m["from"] == input["sender"])
        material = json.loads(message["body"])
        results, source = build_report(material, work, input["documents"])
        return [
            event(
                "transfer",
                {
                    "sender": message["from"],
                    "receiver": received["actor"],
                    "material": material,
                    "leadForwarded": any(
                        p["actor"] == input["lead"] for p in team.received
                    ),
                },
            ),
            event("report", results),
        ], {
            "requests": team.received,
            "dispatch": team.raw,
            "generatedCommand": source,
            "senderReply": sent,
        }
    finally:
        team.close()


def waiting(input, work):
    team = Team(input, work)
    try:
        a, b = input["members"][:2]
        team.members[a]["turns"] = team.members[b]["turns"] = 1
        before = [team.members[a]["turns"], team.members[b]["turns"]]
        # A controlled logical clock moves without any application event.
        logical = input["delayMs"]
        stable = {
            "fromMs": 0,
            "toMs": logical,
            "memberStarts": [team.members[a]["turns"], team.members[b]["turns"]],
            "extraStarts": sum(
                team.members[m]["turns"] - before[i] for i, m in enumerate((a, b))
            ),
        }
        team.send(a, b, json.dumps(input["material"], separators=(",", ":")))
        received = next(p for p in team.received if p["actor"] == b)
        material = json.loads(received["messages"][0]["body"])
        results, source = build_report(material, work, input["documents"])
        return [
            event("stable", stable),
            event(
                "resumed",
                {
                    "targets": [p["actor"] for p in team.received],
                    "memberStarts": [
                        team.members[a]["turns"],
                        team.members[b]["turns"],
                    ],
                    "roundLimit": 32,
                },
            ),
            event("business", results),
        ], {
            "logicalMs": logical,
            "requests": team.received,
            "dispatch": team.raw,
            "generatedCommand": source,
            "scope": "Local waiting regression, not a claimed original product round budget.",
        }
    finally:
        team.close()


def execute(input, work):
    return {
        "graph": graph,
        "race": race,
        "delivery": delivery,
        "write_failure": write_failure,
        "activation_refusal": activation_refusal,
        "notification": notification,
        "shutdown": shutdown,
        "reuse": reuse,
        "waiting": waiting,
    }[input["scenario"]](input, work)
