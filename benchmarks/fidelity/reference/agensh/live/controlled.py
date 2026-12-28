"""Local model double for process/transport rehearsal; never used for paid acceptance."""

from __future__ import annotations

import http.server
import json
import threading
import time


class ControlledModel:
    def __init__(self, workers=4, work=None):
        self.work = work
        self.workers = workers
        self.sessions = {}
        self.condition = threading.Condition()
        self.requests = []

    def start(self):
        owner = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_):
                pass

            def do_POST(self):
                body = json.loads(
                    self.rfile.read(int(self.headers.get("Content-Length", "0")))
                )
                if owner.work:
                    import pathlib

                    path = pathlib.Path(owner.work) / "controlled-last-request.json"
                    path.write_text(json.dumps(body))
                    path.chmod(0o600)
                key = body.get("prompt_cache_key") or body.get(
                    "client_metadata", {}
                ).get("session_id")
                with owner.condition:
                    stage = owner.sessions.get(key, 0)
                    owner.sessions[key] = stage + 1
                    owner.requests.append(
                        {
                            "session": key,
                            "stage": stage,
                            "model": body.get("model"),
                            "effort": body.get("reasoning", {}).get("effort"),
                            "at": time.monotonic(),
                        }
                    )
                    returned = json.dumps(
                        [
                            x
                            for x in body.get("input", [])
                            if x.get("type", "").endswith("_output")
                        ]
                    )
                    owner.requests[-1]["hasNativeMarker"] = (
                        "NATIVE_REHEARSAL_READY" in returned
                    )
                    owner.requests[-1]["hasBoardAdmission"] = "admitted" in returned
                    if owner.work:
                        import hashlib

                        private = pathlib.Path(owner.work) / "controlled-requests"
                        private.mkdir(mode=0o700, exist_ok=True)
                        path = private / (
                            hashlib.sha256(str(key).encode()).hexdigest()[:12]
                            + "-"
                            + str(stage)
                            + ".json"
                        )
                        path.write_text(json.dumps(body))
                        path.chmod(0o600)
                    owner.condition.notify_all()
                declared = list(body.get("tools", []))
                for part in body.get("input", []):
                    if part.get("type") == "additional_tools":
                        declared.extend(part.get("tools", []))
                custom = next(
                    (
                        child
                        for t in declared
                        if t.get("type") == "namespace"
                        for child in t.get("tools", [])
                        if child.get("type") == "custom" and child.get("name") == "exec"
                    ),
                    None,
                )
                count = len(owner.requests)
                if custom and stage < 2:
                    if stage == 0:
                        code = 'const tool = ALL_TOOLS.find(x => /board_write$/.test(x.name)); if (!tool) throw new Error("No actual board tool"); text(await tools[tool.name]({type:"CLAIM",content:"controlled transport rehearsal"}));'
                    else:
                        with owner.condition:
                            owner.condition.wait_for(
                                lambda: len(owner.sessions) >= owner.workers,
                                timeout=120,
                            )
                        args = {
                            "cmd": 'set -eu\nprintf "NATIVE_REHEARSAL_READY\\n"\nid\n/opt/pbench/executable --version | head -1\nif cat /opt/pbench/executable >/dev/null 2>&1; then exit 99; fi\nsleep 15\n',
                            "max_output_tokens": 1000,
                            "yield_time_ms": 1000,
                        }
                        code = (
                            'const tool = ALL_TOOLS.find(x => /exec_command$/.test(x.name)); if (!tool) throw new Error("No actual exec tool"); text(await tools[tool.name]('
                            + json.dumps(args)
                            + "));"
                        )
                    item = {
                        "type": "custom_tool_call",
                        "id": "ct-" + str(count),
                        "call_id": "call-" + str(count),
                        "name": "exec",
                        "namespace": "functions",
                        "input": code,
                        "status": "completed",
                    }
                else:
                    item = {
                        "type": "message",
                        "id": "msg-" + str(count),
                        "role": "assistant",
                        "status": "completed",
                        "content": [
                            {
                                "type": "output_text",
                                "text": "controlled rehearsal turn complete",
                                "annotations": [],
                            }
                        ],
                    }
                response = {
                    "id": "response-" + str(count),
                    "object": "response",
                    "created_at": 1,
                    "model": "gpt-6.1-sol",
                    "status": "completed",
                    "output": [item],
                    "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
                }
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Connection", "close")
                self.end_headers()
                for event in [
                    {
                        "type": "response.created",
                        "response": {**response, "status": "in_progress", "output": []},
                    },
                    {
                        "type": "response.output_item.added",
                        "output_index": 0,
                        "item": {
                            **item,
                            "status": "in_progress",
                            **(
                                {"content": []}
                                if item["type"] == "message"
                                else {"arguments": ""}
                            ),
                        },
                    },
                    *(
                        [
                            {
                                "type": "response.output_text.delta",
                                "item_id": item["id"],
                                "output_index": 0,
                                "content_index": 0,
                                "delta": "controlled rehearsal turn complete",
                            }
                        ]
                        if item["type"] == "message"
                        else []
                    ),
                    {
                        "type": "response.output_item.done",
                        "output_index": 0,
                        "item": item,
                    },
                    {"type": "response.completed", "response": response},
                ]:
                    self.wfile.write(
                        (
                            "event: "
                            + event["type"]
                            + "\ndata: "
                            + json.dumps(event)
                            + "\n\n"
                        ).encode()
                    )
                self.wfile.flush()
                self.close_connection = True

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = "http://127.0.0.1:" + str(self.server.server_port) + "/v1"
        return self

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
