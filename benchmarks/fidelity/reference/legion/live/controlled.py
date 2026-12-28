"""Local Responses protocol fixture. Never forwards to an external model."""

from __future__ import annotations

import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Controlled(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.calls = []
        self.lock = threading.Lock()
        self.serial = 0
        self.thread = threading.Thread(target=self.serve_forever, daemon=True)

    @property
    def url(self):
        return "http://127.0.0.1:" + str(self.server_port) + "/v1"

    def start(self):
        self.thread.start()

    def close(self):
        self.shutdown()
        self.server_close()
        self.thread.join(timeout=5)


def text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(text(v) for v in value)
    if isinstance(value, dict):
        return text(value.get("text", value.get("content", "")))
    return ""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/v1/responses":
            self.send_error(404)
            return
        packet = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        with self.server.lock:
            self.server.serial += 1
            sequence = self.server.serial
        source = packet.get("input", [])
        joined = str(packet.get("instructions", "")) + "\n" + text(source)
        match = re.search(r"You are (agent-\d+),", joined)
        actor = match.group(1) if match else "unknown"
        users = [
            i
            for i, v in enumerate(source)
            if isinstance(v, dict) and v.get("role") == "user"
        ]
        latest = users[-1] if users else -1
        latest_text = text(source[latest]) if latest >= 0 else ""
        final = "The run is ending." in latest_text
        tool_after = any(
            v.get("type") == "function_call_output"
            for v in source[latest + 1 :]
            if isinstance(v, dict)
        )
        command = None
        if not tool_after:
            read = "legion-tool message_board.read --json '{\"unread\":true}'"
            sync = "legion-tool local_workspace.sync --json '{}'"
            if final:
                command = "set -eu; " + sync + "; sh compile.sh; ./executable"
            elif actor == "agent-001" and len(users) <= 1:
                command = (
                    "set -eu; "
                    + read
                    + '; printf \'VALUE = 7\\n\' > probe_value.py; legion-tool local_workspace.commit --json \'{"files":["probe_value.py"],"message":"Rehearsal peer input"}\'; legion-tool local_workspace.publish --json \'{}\'; legion-tool message_board.post --json \'{"text":"@agent-002 the rehearsal peer input is in main"}\''
                )
            elif actor == "agent-002" and len(users) > 1:
                command = (
                    "set -eu; legion-tool message_board.read --json '{}'; "
                    + sync
                    + '; test -f probe_value.py; printf \'#!/usr/bin/env python3\\nfrom probe_value import VALUE\\nprint(VALUE + 5)\\n\' > probe_calc.py; printf \'#!/bin/sh\\nset -eu\\nrm -f ./executable\\ncp probe_calc.py executable\\nchmod +x executable\\n\' > compile.sh; chmod +x compile.sh; legion-tool local_workspace.commit --json \'{"files":["probe_calc.py","compile.sh"],"message":"Rehearsal peer consumer"}\'; legion-tool local_workspace.publish --json \'{}\''
                )
            else:
                command = "set -eu; " + read + "; " + sync
        with self.server.lock:
            self.server.calls.append(
                {
                    "sequence": sequence,
                    "actor": actor,
                    "final": final,
                    "command": command,
                }
            )
        response_id = "resp_controlled_" + str(sequence)
        item_id = ("fc_" if command else "msg_") + str(sequence)
        item = (
            {
                "id": item_id,
                "type": "function_call",
                "status": "in_progress",
                "call_id": "call_" + str(sequence),
                "name": "bash",
                "arguments": "",
            }
            if command
            else {
                "id": item_id,
                "type": "message",
                "status": "in_progress",
                "role": "assistant",
                "content": [],
            }
        )
        response = {
            "id": response_id,
            "object": "response",
            "created_at": int(time.time()),
            "status": "in_progress",
            "model": "gpt-6.1-sol",
            "output": [],
        }
        events = []

        def emit(kind, **value):
            events.append({"type": kind, "sequence_number": len(events), **value})

        emit("response.created", response=response)
        emit("response.in_progress", response=response)
        emit("response.output_item.added", output_index=0, item=dict(item))
        if command:
            arguments = json.dumps({"command": command, "timeout": 60})
            emit(
                "response.function_call_arguments.delta",
                item_id=item_id,
                output_index=0,
                delta=arguments,
            )
            emit(
                "response.function_call_arguments.done",
                item_id=item_id,
                output_index=0,
                arguments=arguments,
            )
            item = {**item, "status": "completed", "arguments": arguments}
        else:
            part = {"type": "output_text", "text": "", "annotations": []}
            emit(
                "response.content_part.added",
                item_id=item_id,
                output_index=0,
                content_index=0,
                part=part,
            )
            emit(
                "response.output_text.delta",
                item_id=item_id,
                output_index=0,
                content_index=0,
                delta="Controlled rehearsal turn completed.",
            )
            emit(
                "response.output_text.done",
                item_id=item_id,
                output_index=0,
                content_index=0,
                text="Controlled rehearsal turn completed.",
            )
            part = {**part, "text": "Controlled rehearsal turn completed."}
            emit(
                "response.content_part.done",
                item_id=item_id,
                output_index=0,
                content_index=0,
                part=part,
            )
            item = {**item, "status": "completed", "content": [part]}
        emit("response.output_item.done", output_index=0, item=item)
        response = {
            **response,
            "status": "completed",
            "output": [item],
            "usage": {
                "input_tokens": 100,
                "output_tokens": 20,
                "total_tokens": 120,
                "input_tokens_details": {"cached_tokens": 0},
                "output_tokens_details": {"reasoning_tokens": 0},
            },
        }
        emit("response.completed", response=response)
        payload = "".join(
            "event: " + v["type"] + "\ndata: " + json.dumps(v) + "\n\n" for v in events
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
