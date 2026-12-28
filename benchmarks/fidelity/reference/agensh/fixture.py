"""Private scoped services for executing the pinned upstream code."""

from __future__ import annotations
import asyncio, contextlib, importlib.util, json, os, secrets, socket, subprocess, sys, time, urllib.request
from pathlib import Path

REVISION = "b1b4a11e67d5dae759240b56c2babbbbf1344f73"
LEDGER = []
ROOT = Path(os.environ["AGENSH_REF"]).resolve()


def process(*args, **kw):
    result = subprocess.run(
        list(map(str, args)), capture_output=True, timeout=kw.pop("timeout", 180), **kw
    )
    if result.returncode:
        if result.stderr:
            sys.stderr.write(result.stderr.decode(errors="replace"))
        result.check_returncode()
    return result


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    obj = importlib.util.module_from_spec(spec)
    sys.modules[name] = obj
    spec.loader.exec_module(obj)
    return obj


def pin():
    if (
        process("git", "-C", ROOT, "rev-parse", "HEAD").stdout.decode().strip()
        != REVISION
    ):
        raise ValueError("Agensh source revision mismatch")
    if process("git", "-C", ROOT, "status", "--porcelain").stdout:
        raise ValueError("Agensh source checkout is dirty")


def freeport():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http(url, payload=None):
    req = urllib.request.Request(
        url,
        data=None if payload is None else json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


class Board:
    """Real MySQL schema and upstream Board process or route functions."""

    def __init__(self, work):
        self.work = Path(work)
        self.work.mkdir(parents=True, exist_ok=True)
        self.name = "anyswarm-fidelity-a-" + secrets.token_hex(6)
        self.label = "fidelity-" + secrets.token_hex(8)
        self.password = secrets.token_hex(12)
        self.port = 0
        self.server = None
        self.pool = None
        self.closed = False
        self.proof = {
            "label": self.label,
            "resource": self.name,
            "requested": False,
            "removed": False,
            "processStopped": False,
        }
        LEDGER.append(self.proof)

    def start(self):
        self.proof["requested"] = True
        process(
            "docker",
            "run",
            "-d",
            "--pull=never",
            "--name",
            self.name,
            "--label",
            "anyswarm.fidelity=" + self.label,
            "--memory=1g",
            "--cpus=2",
            "--pids-limit=256",
            "-p",
            "127.0.0.1::3306",
            "--tmpfs",
            "/var/lib/mysql:rw",
            "-e",
            "MYSQL_ROOT_PASSWORD=" + self.password,
            "-e",
            "MYSQL_DATABASE=agensh",
            "-e",
            "MYSQL_USER=agensh",
            "-e",
            "MYSQL_PASSWORD=" + self.password,
            "-v",
            str(ROOT / "core/docker/mysql-init") + ":/docker-entrypoint-initdb.d:ro",
            "mysql:8.4",
        )
        inspected = json.loads(process("docker", "inspect", self.name).stdout)[0]
        self.port = int(
            inspected["NetworkSettings"]["Ports"]["3306/tcp"][0]["HostPort"]
        )
        self.dsn = f"mysql://agensh:{self.password}@127.0.0.1:{self.port}/agensh"
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            result = subprocess.run(
                [
                    "docker",
                    "exec",
                    "-e",
                    "MYSQL_PWD=" + self.password,
                    self.name,
                    "mysql",
                    "--protocol=TCP",
                    "-h127.0.0.1",
                    "-uagensh",
                    "-Dagensh",
                    "-e",
                    "SELECT COUNT(*) FROM board_gists",
                ],
                capture_output=True,
            )
            if result.returncode == 0:
                break
            time.sleep(0.3)
        else:
            raise RuntimeError("Scoped MySQL did not become ready")
        return self

    async def routes(self):
        os.environ.update(
            MYSQL_DSN=self.dsn,
            BOARD_ACP_ROOT=str(self.work / "acp"),
            BOARD_MEMBERS_JSON=json.dumps(
                {"team": ["worker1", "worker2", "worker3", "worker4"]}
            ),
            SYSTEM_AGENTS="worker1,worker2,worker3,worker4",
            SECRET_SERVICE_INTERNAL_AUTH="test-internal",
        )
        sys.path.insert(0, str(ROOT / "core/board-service"))
        for n in ["main", "shared_lessons", "verifier", "unfold", "gquery"]:
            sys.modules.pop(n, None)
        self.api = module("main", "core/board-service/main.py")
        await self.api._startup()
        self.pool = self.api.STATE.pool
        from starlette.requests import Request

        self.request = Request(
            {
                "type": "http",
                "client": ("127.0.0.1", 1),
                "method": "POST",
                "headers": [],
                "path": "/",
            }
        )
        return self

    async def note(self, type, content, author="worker1", delegation=None, turn=None):
        n = self.api.NoteIn(
            thread_id=author,
            type=type,
            content=content,
            delegation_id=delegation,
            turn_id=turn,
        )
        r = await self.api.post_note("team", n, self.request, "")
        return r.model_dump()

    async def live(self):
        return await self.api.STATE.board("team").read()

    async def history(self, words="", types=""):
        return await self.api.get_grep(
            "team",
            self.request,
            viewer="worker2",
            words=words,
            limit=500,
            types=types,
            x_internal_auth="",
        )

    async def snapshot(self, viewer):
        return await self.api.get_snapshot(
            self.request, viewer=viewer, boards="team", fresh=False, x_internal_auth=""
        )

    async def query(self, sql, args=()):
        import aiomysql

        async with self.pool.acquire() as c:
            async with c.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(sql, args)
                return await cur.fetchall()

    async def disconnect(self):
        if self.pool:
            await self.api._shutdown()
            self.pool = None

    def serve(self):
        if self.pool:
            raise RuntimeError("Disconnect in-process pool before serving")
        self.httpport = freeport()
        env = {
            **os.environ,
            "MYSQL_DSN": self.dsn,
            "BOARD_ACP_ROOT": str(self.work / "acp"),
            "BOARD_MEMBERS_JSON": json.dumps(
                {"team": ["worker1", "worker2", "worker3", "worker4"]}
            ),
            "SYSTEM_AGENTS": "worker1,worker2,worker3,worker4",
            "SECRET_SERVICE_INTERNAL_AUTH": "test-internal",
        }
        self.log = (self.work / "board.log").open("wb")
        self.server = subprocess.Popen(
            [
                sys.executable,
                "-B",
                "-m",
                "uvicorn",
                "main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(self.httpport),
                "--log-level",
                "warning",
            ],
            cwd=ROOT / "core/board-service",
            env=env,
            stdout=self.log,
            stderr=self.log,
        )
        self.url = "http://127.0.0.1:" + str(self.httpport)
        for _ in range(200):
            if self.server.poll() is not None:
                raise RuntimeError(
                    "Original Board process exited: " + str(self.server.returncode)
                )
            try:
                if http(self.url + "/healthz"):
                    return self
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("Original Board HTTP listener not ready")

    def close(self):
        if self.server:
            self.server.terminate()
            try:
                self.server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.server.kill()
                self.server.wait(timeout=5)
            self.log.close()
        subprocess.run(
            ["docker", "rm", "--force", "--volumes", self.name],
            capture_output=True,
            timeout=60,
        )
        remaining = process(
            "docker", "ps", "-aq", "--filter", "label=anyswarm.fidelity=" + self.label
        ).stdout.strip()
        if remaining:
            raise RuntimeError("Scoped MySQL container remained")
        self.proof.update(
            removed=True,
            processStopped=self.server is None or self.server.poll() is not None,
        )
        self.closed = True


def cleanentry(e):
    return {
        key: e.get(key)
        for key in (
            "thread_id",
            "type",
            "content",
            "delegation_id",
            "_invalidated_by_fail",
            "_verified_checkpoint",
        )
        if e.get(key) is not None
    }
