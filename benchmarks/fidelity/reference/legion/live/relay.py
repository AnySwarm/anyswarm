"""Bounded host relay: scoped root ticket stays in this process's memory only."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import stat
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import httpx

MODEL = "gpt-6.1-sol"


def read_ticket(path: Path) -> str:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if (
            not stat.S_ISREG(info.st_mode)
            or stat.S_IMODE(info.st_mode) != 0o600
            or info.st_uid != os.getuid()
        ):
            raise ValueError(
                "Relay ticket must be a current-user-owned regular 0600 file"
            )
        ticket = os.read(fd, 16385).decode().strip()
        if not ticket or len(ticket) > 16384 or "\n" in ticket or "\r" in ticket:
            raise ValueError("Malformed scoped relay ticket")
        return ticket
    finally:
        os.close(fd)


class Bridge(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(
        self, root_url: str, ticket: str, host: str, work: Path, seconds: float
    ):
        parsed = urlsplit(root_url)
        if (
            parsed.scheme != "http"
            or parsed.hostname != "127.0.0.1"
            or not parsed.port
            or parsed.username
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("Root relay URL must be an explicit loopback HTTP URL")
        if parsed.path.rstrip("/") != "/v1":
            raise ValueError("Root relay URL must end in /v1")
        super().__init__((host, 0), Handler)
        self.root_url = root_url.rstrip("/")
        self.ticket = ticket
        self.key = secrets.token_urlsafe(32)
        self.work = work
        work.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.limit = threading.BoundedSemaphore(4)
        self.expires = time.monotonic() + seconds
        self.closed = threading.Event()
        self.serial = 0
        self.calls = []
        self.active = set()
        self.thread = threading.Thread(target=self.serve_forever, daemon=True)

    @property
    def url(self):
        return "http://" + self.server_address[0] + ":" + str(self.server_port) + "/v1"

    def start(self):
        self.thread.start()

    def expire_after(self, seconds: float):
        self.expires = min(self.expires, time.monotonic() + max(0, seconds))

    def close(self):
        self.closed.set()
        with self.lock:
            active = list(self.active)
        for response in active:
            try:
                response.close()
            except (httpx.HTTPError, OSError, RuntimeError):
                pass  # best effort close; worker cleanup must continue
        self.shutdown()
        self.server_close()
        self.thread.join(timeout=5)
        self.ticket = ""
        self.key = ""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def log_message(self, *args):
        pass

    def reply(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def authorized(self):
        return hmac.compare_digest(
            self.headers.get("Authorization", ""), "Bearer " + self.server.key
        )

    def do_GET(self):
        if self.path != "/v1/models":
            self.reply(404, {"error": "route not available"})
            return
        # Local metadata, explicitly not an upstream provider capability claim.
        self.reply(
            200,
            {
                "object": "list",
                "data": [
                    {
                        "id": MODEL,
                        "object": "model",
                        "max_model_len": 200000,
                        "max_tokens": 32768,
                    }
                ],
            },
        )

    def do_POST(self):
        if self.path != "/v1/responses":
            self.reply(404, {"error": "only Responses is forwarded"})
            return
        if not self.authorized():
            self.reply(401, {"error": "invalid run bridge authorization"})
            return
        if self.server.closed.is_set() or time.monotonic() >= self.server.expires:
            self.reply(410, {"error": "run route expired"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.reply(400, {"error": "invalid request length"})
            return
        if not 0 < length <= 16 * 1024 * 1024:
            self.reply(413, {"error": "invalid request size"})
            return
        data = self.rfile.read(length)
        try:
            packet = json.loads(data)
            if not isinstance(packet, dict):
                raise TypeError("expected request object")
            if packet.get("model") != MODEL:
                raise ValueError("unexpected model")
            reasoning = packet.get("reasoning")
            if not isinstance(reasoning, dict) or reasoning.get("effort") != "medium":
                raise ValueError("expected medium reasoning")
        except (ValueError, TypeError) as error:
            self.reply(400, {"error": str(error)})
            return
        remaining = self.server.expires - time.monotonic()
        if not self.server.limit.acquire(timeout=max(0, min(remaining, 30))):
            self.reply(503, {"error": "four active requests already in progress"})
            return
        record = None
        response = None
        sent = False
        try:
            if self.server.closed.is_set() or time.monotonic() >= self.server.expires:
                self.reply(410, {"error": "run route expired"})
                return
            with self.server.lock:
                self.server.serial += 1
                number = self.server.serial
                record = {
                    "sequence": number,
                    "receivedAt": time.time(),
                    "monotonic": time.monotonic(),
                    "requestSha256": hashlib.sha256(data).hexdigest(),
                    "model": packet["model"],
                }
                self.server.calls.append(record)
            (self.server.work / f"{number:05d}.request.json").write_bytes(data)
            # Only a scoped ticket is forwarded; caller headers, cookies and URLs are discarded.
            timeout = httpx.Timeout(
                connect=5,
                read=max(1, self.server.expires - time.monotonic()),
                write=30,
                pool=5,
            )
            with httpx.Client(timeout=timeout, trust_env=False) as client:
                request = client.build_request(
                    "POST",
                    self.server.root_url + "/responses",
                    content=data,
                    headers={
                        "Authorization": "Bearer " + self.server.ticket,
                        "Content-Type": "application/json",
                        "Accept": "text/event-stream",
                    },
                )
                response = client.send(request, stream=True)
                with self.server.lock:
                    self.server.active.add(response)
                record["status"] = response.status_code
                self.send_response(response.status_code)
                self.send_header(
                    "Content-Type",
                    response.headers.get("content-type", "application/json"),
                )
                self.send_header("Connection", "close")
                self.end_headers()
                sent = True
                with (self.server.work / f"{number:05d}.response").open(
                    "wb"
                ) as captured:
                    for chunk in response.iter_bytes():
                        if (
                            self.server.closed.is_set()
                            or time.monotonic() >= self.server.expires
                        ):
                            break
                        captured.write(chunk)
                        self.wfile.write(chunk)
                        self.wfile.flush()
                record["finishedAt"] = time.time()
        except (httpx.HTTPError, OSError, RuntimeError) as error:
            if record is not None:
                record["error"] = type(error).__name__
            if not sent:
                try:
                    self.reply(502, {"error": "scoped relay transport failed"})
                except OSError:
                    pass
        finally:
            if response is not None:
                with self.server.lock:
                    self.server.active.discard(response)
                try:
                    response.close()
                except (httpx.HTTPError, OSError, RuntimeError):
                    pass  # an already closed stream needs no retry
            self.close_connection = True
            with self.server.lock:
                (self.server.work / "index.json").write_text(
                    json.dumps(self.server.calls, indent=2)
                )
            self.server.limit.release()
