"""Offline Streamable HTTP Judge. Emits receipts separately from client responses."""
import hashlib
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(sys.argv[1])
lock = threading.Lock()
receipts = {}
initializations = 0
statuses = 0
schema = {"type": "object", "properties": {"text": {"type": "string"}},
          "required": ["text"], "additionalProperties": False}


def record(name, identity, digest):
    with lock, (root / "ledger").open("a") as stream:
        stream.write(json.dumps(dict(name=name, identity=identity, digest=digest,
                                     at=time.time_ns() // 1000)) + "\n")


class Judge(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.send_error(405)

    def do_POST(self):
        global initializations, statuses
        packet = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        method = packet["method"]
        params = packet.get("params", {})
        if method == "notifications/initialized":
            self.send_response(202)
            self.end_headers()
            return
        if method == "initialize":
            with lock:
                initializations += 1
                ordinal = initializations
            if (root / "observe-initialize").exists():
                record("initialize", str(ordinal), "")
            failure = root / "fail-initialize"
            if failure.exists() and failure.read_text().strip() == str(ordinal):
                self.send_error(503)
                return
            result = {"protocolVersion": params["protocolVersion"],
                      "serverInfo": {"name": "local-judge", "version": "1"},
                      "capabilities": {"tools": {}}}
        elif method == "tools/list":
            first = "cursor" not in params
            names = ["check", "unlisted"] if first else ["submit", "status", "reject", "slow", "invalid"]
            result = {"tools": [{"name": n, "inputSchema": schema if n != "status" else {
                "type": "object", "properties": {"operationId": {"type": "string"}},
                "required": ["operationId"]}, "description": n} for n in names]}
            if first:
                result["nextCursor"] = "2"
        elif method == "tools/call":
            args, name = params["arguments"], params["name"]
            identity = params.get("_meta", {}).get("anyswarm/operationId", "")
            digest = hashlib.sha256(args.get("text", "").encode()).hexdigest()
            record(name, identity, digest)
            if name == "check":
                until = time.monotonic() + 10
                while not (root / "ready").exists() and time.monotonic() < until:
                    time.sleep(0.01)
            if name == "slow":
                time.sleep(1)
            if name == "submit":
                receipts[identity] = {"operationId": identity, "state": "confirmed",
                                      "effect": "committed", "receiptRef": digest}
                if not (root / "reply").exists():
                    self.close_connection = True
                    return
            value = receipts.get(args.get("operationId")) if name == "status" else {"digest": digest}
            if name == "status":
                with lock:
                    statuses += 1
                    ordinal = statuses
                override = root / "status-override.json"
                if override.exists() and value:
                    value = dict(value, **json.loads(override.read_text()))
                gate = root / ("status-hold-" + str(ordinal))
                until = time.monotonic() + 10
                while gate.exists() and time.monotonic() < until:
                    time.sleep(0.005)
            if name == "status" and value and (root / "stale").exists():
                value = dict(value, operationId="old")
            if (root / "delay").exists():
                time.sleep(0.005)
            record(name + ".done", identity, digest)
            result = {"content": [{"type": "text", "text": "bad" if name == "invalid" else json.dumps(value)}],
                      "isError": name == "reject"}
        else:
            self.send_error(400)
            return
        body = json.dumps({"jsonrpc": "2.0", "id": packet["id"], "result": result}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), Judge)
    print(server.server_port, flush=True)
    server.serve_forever()
