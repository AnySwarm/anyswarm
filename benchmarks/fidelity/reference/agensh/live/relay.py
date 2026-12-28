"""Expiring private model route. It never accepts a URL, credential or model from workers."""

from __future__ import annotations

import hashlib
import hmac
import http.client
import http.server
import ipaddress
import json
import secrets
import socket
import threading
import time
import urllib.parse


class ScopedRelay:
    def __init__(self, upstream, token, bind, work, max_concurrent=4):
        self.upstream = urllib.parse.urlsplit(upstream.rstrip("/"))
        if (
            self.upstream.scheme != "http"
            or not ipaddress.ip_address(
                socket.gethostbyname(self.upstream.hostname)
            ).is_loopback
        ):
            raise ValueError("Root relay must be a loopback HTTP URL")
        if (
            self.upstream.username
            or self.upstream.password
            or self.upstream.query
            or self.upstream.fragment
        ):
            raise ValueError("Relay URL must not contain credentials or query")
        self.token = token
        self.key = secrets.token_urlsafe(32)
        self.bind = bind
        self.work = work
        self.armed = False
        self.deadline = 0
        self.maximum = max_concurrent
        self.gate = threading.BoundedSemaphore(max_concurrent)
        self.lock = threading.Lock()
        self.connections = set()
        self.requests = []
        self.server = None

    def arm(self, seconds):
        self.deadline = time.monotonic() + seconds
        self.armed = True

    def start(self):
        owner = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_):
                pass

            def error(self, status, text):
                body = text.encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)
                self.close_connection = True

            def do_POST(self):
                if self.path not in ["/v1/responses", "/responses"]:
                    return self.error(404, "Unknown route")
                if not hmac.compare_digest(
                    self.headers.get("Authorization", ""), "Bearer " + owner.key
                ):
                    return self.error(401, "Wrong scope")
                if not owner.armed or time.monotonic() >= owner.deadline:
                    return self.error(410, "Model window closed")
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 32 * 1024 * 1024:
                    return self.error(413, "Request too large")
                body = self.rfile.read(size)
                try:
                    payload = json.loads(body)
                except ValueError:
                    return self.error(400, "Expected JSON")
                if (
                    payload.get("model") != "gpt-6.1-sol"
                    or (payload.get("reasoning") or {}).get("effort") != "medium"
                ):
                    return self.error(400, "Unexpected model configuration")
                if not owner.gate.acquire(timeout=30):
                    return self.error(429, "Four-seat route is busy")
                connection = None
                sent = False
                started = time.monotonic()
                try:
                    if time.monotonic() >= owner.deadline:
                        return self.error(410, "Model window closed")
                    connection = http.client.HTTPConnection(
                        owner.upstream.hostname,
                        owner.upstream.port,
                        timeout=min(600, max(1, owner.deadline - time.monotonic())),
                    )
                    with owner.lock:
                        owner.connections.add(connection)
                    connection.request(
                        "POST",
                        owner.upstream.path.rstrip("/") + "/responses",
                        body,
                        {
                            "Content-Type": "application/json",
                            "Accept": "text/event-stream",
                            "Authorization": "Bearer " + owner.token,
                        },
                    )
                    response = connection.getresponse()
                    self.send_response(response.status)
                    self.send_header(
                        "Content-Type",
                        response.getheader("Content-Type", "text/event-stream"),
                    )
                    self.send_header("Connection", "close")
                    self.end_headers()
                    sent = True
                    while time.monotonic() < owner.deadline:
                        chunk = response.read1(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        self.wfile.flush()
                    with owner.lock:
                        owner.requests.append(
                            {
                                "status": response.status,
                                "elapsedSeconds": round(time.monotonic() - started, 3),
                                "model": payload["model"],
                                "effort": "medium",
                                "requestSha256": hashlib.sha256(body).hexdigest(),
                                "hasTeamRole": "You are team-worker"
                                in json.dumps(payload.get("input", [])),
                                "hasTask": "jgm__pandoc.5caad90"
                                in json.dumps(payload.get("input", [])),
                                "toolNamespaces": [
                                    t.get("name")
                                    for t in [
                                        *payload.get("tools", []),
                                        *(
                                            t
                                            for part in payload.get("input", [])
                                            if part.get("type") == "additional_tools"
                                            for t in part.get("tools", [])
                                        ),
                                    ]
                                    if t.get("type") == "namespace"
                                ],
                            }
                        )
                except Exception as error:
                    with owner.lock:
                        owner.requests.append(
                            {"status": "transport-error", "type": type(error).__name__}
                        )
                    if not sent:
                        self.error(502, "Scoped route failed")
                finally:
                    self.close_connection = True
                    if connection:
                        with owner.lock:
                            owner.connections.discard(connection)
                        connection.close()
                    owner.gate.release()

        self.server = http.server.ThreadingHTTPServer((self.bind, 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://{self.bind}:{self.server.server_port}"
        return self

    def close(self):
        self.armed = False
        self.deadline = 0
        if self.server:
            self.server.shutdown()
            self.server.server_close()
            self.thread.join(timeout=5)
        with self.lock:
            for c in list(self.connections):
                c.close()
            self.connections.clear()
        self.key = ""
        self.token = ""
