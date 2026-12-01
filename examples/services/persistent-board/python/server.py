"""Loopback REST adapter for Board. Host credentials never reach an Agent."""
import argparse
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from board import Board


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--database", required=True)
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    token = os.environ["BOARD_TOKEN"]
    board = Board(args.database)

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def authorized(self):
            if hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + token):
                return True
            self.reply(401, {"error": "AUTH_REQUIRED"})
            return False

        def do_GET(self):
            if not self.authorized():
                return
            if self.path == "/health":
                self.reply(200, {"ready": True})
            elif self.path == "/entries":
                self.reply(200, board.list())
            else:
                self.reply(404, {"error": "NOT_FOUND"})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/entries":
                self.reply(404, {"error": "NOT_FOUND"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 65536:
                    raise ValueError("Body exceeds the request limit")
                payload = json.loads(self.rfile.read(length))
                if set(payload) != {"text", "authorId"}:
                    raise ValueError("Expected text and the authenticated Host's caller identity")
                self.reply(201, board.publish(payload["authorId"], payload["text"]))
            except (ValueError, TypeError, KeyError):
                self.reply(400, {"error": "INVALID_ENTRY"})

        def log_message(self, format, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(json.dumps({"url": "http://127.0.0.1:%d" % server.server_port}), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
