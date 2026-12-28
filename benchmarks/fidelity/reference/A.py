#!/usr/bin/env python3
"""Execute the fixed Agensh 1.5 implementation with independent controlled inputs."""

from __future__ import annotations
import asyncio, contextlib, copy, hashlib, json, os, sys, time, types, shutil, subprocess, signal, threading, http.server, urllib.request
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent / "agensh"))
from fixture import Board, ROOT, REVISION, module, pin, cleanentry, process, LEDGER


def event(key, value):
    return {"key": key, "value": value}


def result(values, **raw):
    return {
        "events": [event(k, v) for k, v in values.items()],
        "raw": {"upstream": REVISION, **raw},
    }


def environment():
    sys.path.insert(0, str(ROOT))
    sys.path.insert(0, str(ROOT / "core/common"))
    sys.path.insert(0, str(ROOT / "core/board-service"))


def config():
    environment()
    from tasks.programbench.skill_pack import config

    return copy.deepcopy(config)


def a01(packet):
    schedule = module("agensh_wake", "core/common/wake_schedule.py")
    cfg = config()
    n = packet["input"]["workers"]
    duration = packet["input"]["durationMs"]
    staggers = schedule.staggers(schedule.parse(), n)
    starts = [0]
    for gap in staggers:
        starts.append(starts[-1] + gap * 1000)
    return result(
        {
            "starts": starts,
            "skills": sorted(set(h.group for h in cfg.active_hooks())),
            "sharedEnd": duration,
        },
        calls=["wake_schedule.staggers", "SkillConfig.active_hooks"],
        config=dict(cfg.params),
        workerCount=n,
    )


def a14_clock(packet):
    r = module("agensh_run_control", "core/common/run_control.py")
    i = packet["input"]
    work = Path(packet["work"])
    path = work / "control.json"
    data = r.write_control(path, i["start"], i["duration"])
    refresh = [r.refresh_allowed(path, i["start"] + t) for t in i["ticks"]]
    # Admission is the recorded authorization time, independent of the later connection clock.
    admission = [
        r.admitted({"admitted_at_ms": i["start"] + t}, path) for t in i["ticks"]
    ]
    admission.append(r.admitted({"admitted_at_ms": i["start"] + 2699999}, path))
    return result(
        {"refresh": refresh, "admitted": admission},
        control=data,
        lateConnectionNow=i["start"] + 2700001,
        calls=["write_control", "refresh_allowed", "admitted"],
    )


def runtime(packet, which):
    environment()
    from skills.infra.testing import FakeHost
    from skills.infra.runtime import Runtime
    from skills.infra.host import RunConfig

    cfg = config()
    host = FakeHost(
        root=Path(packet["work"]) / "host",
        workers=["idle", "busy", "pending", "retired"]
        if which == "idle"
        else ["worker1"],
        seconds=3600,
    )
    rt = Runtime(
        cfg,
        host,
        run_config=RunConfig(
            seconds=3600,
            board="team",
            workers=host.slots(),
            agent={"environment": {"AGENT_HARNESS": "copilot"}},
        ),
    )
    try:
        if which == "reminders":
            for t in packet["input"]["ticks"]:
                host.clock = t
                rt.step(sync=True)
            reminders = [
                {
                    "at": int(x["at"] * 1000),
                    "title": x["title"],
                    "kind": x["kind"],
                    "noRefresh": "No worker session will be refreshed" in x["text"],
                }
                for x in host.board_posts
            ]
            return result(
                {"reminders": reminders},
                calls=["Runtime.step", "deadline_landing", "deadline_final"],
                boardPosts=host.board_posts,
            )
        if which == "idle":
            for worker in host.slots():
                host.push_event("session.begin", agent=worker, account=worker)
            rt.step(sync=True)
            host.push_event("turn.begin", agent="busy")
            host.queues["pending"] = 1
            host.retired_workers.add("retired")
            host.push_event("session.end", agent="retired", reason="retire")
            rt.step(sync=True)
            for t in packet["input"]["ticks"]:
                host.clock = t
                rt.step(sync=True)
            return result(
                {
                    "nudges": [int(x["at"] * 1000) for x in host.dms],
                    "recipients": [x["agent"] for x in host.dms],
                },
                calls=["Runtime.step", "register_idle_watchdog"],
                messages=host.dms,
                errors=rt.errors,
            )
        messages = []
        for has_note in packet["input"]["notes"]:
            host.clock += 1
            host.push_event("session.begin", agent="worker1", account="worker1")
            rt.step(sync=True)
            host.push_event("turn.begin", agent="worker1", account="worker1")
            rt.step(sync=True)
            if has_note:
                host.newest_notes["worker1"] = int(host.clock)
            host.push_event(
                "turn.end", agent="worker1", account="worker1", stop="end_turn"
            )
            rt.step(sync=True)
            messages.append(len(host.dms))
            host.push_event("turn.begin", agent="worker1", account="worker1")
            rt.step(sync=True)
            host.push_event(
                "turn.end", agent="worker1", account="worker1", stop="end_turn"
            )
            rt.step(sync=True)
        return result(
            {"nudges": messages, "repeat": len(host.dms)},
            calls=["Runtime.step", "register_publish_nudge"],
            messages=host.dms,
            errors=rt.errors,
        )
    finally:
        rt.shutdown()


def build_router(work):
    root = Path(work) / "router"
    shutil.copytree(ROOT / "core/mini-router", root)
    process(
        "npm",
        "ci",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        cwd=root,
    )
    process("npm", "run", "build", cwd=root)
    return root / "dist"


def routercase(packet):
    dist = build_router(packet["work"])
    board = Board(Path(packet["work"]) / "mysql") if packet["id"] == "A02" else None
    try:
        if board:
            board.start()
        env = {**os.environ, "AGENSH_ROUTER_DIST": str(dist.resolve())}
        if board:
            env["MYSQL_DSN"] = board.dsn
        response = process(
            "node",
            Path(__file__).parent / "agensh/router.mjs",
            input=json.dumps(packet).encode(),
            env=env,
        )
        return json.loads(response.stdout)
    finally:
        if board:
            board.close()


def publish_runtime(packet):
    environment()
    from skills.infra.testing import FakeHost
    from skills.infra.runtime import Runtime
    from skills.infra.host import RunConfig

    counts = []
    after = []
    raw = []
    for index, has_note in enumerate(packet["input"]["notes"]):
        host = FakeHost(
            root=Path(packet["work"]) / ("host-" + str(index)),
            workers=["worker1"],
            seconds=3600,
        )
        rt = Runtime(
            config(),
            host,
            run_config=RunConfig(
                seconds=3600,
                board="team",
                workers=host.slots(),
                agent={"environment": {"AGENT_HARNESS": "copilot"}},
            ),
        )
        try:
            host.push_event("session.begin", agent="worker1", account="worker1")
            rt.step(sync=True)
            host.push_event("turn.begin", agent="worker1", account="worker1")
            rt.step(sync=True)
            if has_note:
                host.newest_notes["worker1"] = 1
            host.push_event(
                "turn.end", agent="worker1", account="worker1", stop="end_turn"
            )
            rt.step(sync=True)
            counts.append(len(host.dms))
            if host.dms:
                host.push_event("turn.begin", agent="worker1", account="worker1")
                rt.step(sync=True)
                host.push_event(
                    "turn.end", agent="worker1", account="worker1", stop="end_turn"
                )
                rt.step(sync=True)
            after.append(len(host.dms))
            raw.append(host.dms)
        finally:
            rt.shutdown()
    return result(
        {"nudges": counts, "repeat": after},
        calls=["Runtime.step", "publish_nudge"],
        messages=raw,
    )


async def boardcase(packet):
    id = packet["id"]
    vector = packet["vector"]
    i = packet["input"]
    board = Board(packet["work"]).start()
    try:
        await board.routes()
        api = board.api
        lessons = sys.modules["shared_lessons"]
        clock = types.SimpleNamespace(time=lambda: 100000.0)
        api.time = clock
        lessons.time = clock
        if id == "A06":
            await board.note("CLAIM", i["task"], "worker1")
            await board.note("CLAIM", i["task"], "worker2")
            entries = await board.live()
            a = await board.snapshot("worker1")
            b = await board.snapshot("worker2")
            # The fixture's member receives the actual shared view before deciding to change its claim.
            observed = "worker1/CLAIM" in b["boards"]["team"]["rendered"]
            if observed:
                await board.note("CLAIM", "tokenize", "worker2")
            return result(
                {
                    "claims": [e["thread_id"] for e in entries],
                    "readers": ["worker1", "worker2"],
                    "nextChoice": "tokenize" if observed else "normalize",
                },
                calls=["post_note", "get_snapshot"],
                snapshots=[a, b],
                entries=[cleanentry(e) for e in await board.live()],
            )
        if id == "A07":
            clock = types.SimpleNamespace(time=lambda: 100000.0)
            api.time = clock
            lessons.time = clock
            await board.note("CLAIM", "normalize", "worker1")
            visible = []
            for tick in i["ticks"]:
                clock.time = lambda t=tick: 100000.0 + t
                visible.append(any(e["type"] == "CLAIM" for e in await board.live()))
            history = await board.history("normalize")
            return result(
                {
                    "visible": visible,
                    "history": [
                        {
                            "author": r["thread_id"],
                            "type": r["type"],
                            "content": r["content"],
                        }
                        for r in history["entries"]
                    ],
                },
                calls=["SharedLessons._is_expired_claim", "get_grep"],
                history=history,
            )
        if id == "A08" and vector == "caps":
            lengths = []
            statuses = []
            for type in [
                "FACT",
                "OBSERVED",
                "FAIL",
                "CLAIM",
                "PATCH_SUMMARY",
                "SUGGESTION",
            ]:
                for length in i[
                    "long" if type in ["PATCH_SUMMARY", "SUGGESTION"] else "short"
                ]:
                    prefix = (
                        "files=x | idea=y | evidence=passed "
                        if type == "PATCH_SUMMARY"
                        else "change=x | evidence=passed "
                        if type == "SUGGESTION"
                        else ""
                    )
                    content = prefix + "x" * (length - len(prefix))
                    response = await board.note(type, content)
                    rows = await board.query(
                        "SELECT content FROM board_gists ORDER BY id DESC LIMIT 1"
                    )
                    lengths.append(
                        [
                            type,
                            length,
                            len(rows[0]["content"])
                            if rows and response["status"] == "admitted"
                            else None,
                        ]
                    )
                    statuses.append(response["status"])
            count = (await board.query("SELECT COUNT(*) AS n FROM board_gists"))[0]["n"]
            return result(
                {"lengths": lengths, "statuses": statuses, "historyCount": count},
                calls=["verify_note", "SharedLessons.prepare", "_persist_gist"],
            )
        if id == "A08":
            statuses = []
            for typ in ["PATCH_SUMMARY", "SUGGESTION"]:
                for ev in i["values"]:
                    body = (
                        "files=x | idea=fix "
                        if typ == "PATCH_SUMMARY"
                        else "change=fix "
                    ) + (
                        (" | evidence=" + ("probe passed" if ev == "valid" else ev))
                        if ev != "missing"
                        else ""
                    )
                    statuses.append((await board.note(typ, body))["status"])
            history = await board.history(types="PATCH_SUMMARY|SUGGESTION")
            return result(
                {
                    "statuses": statuses,
                    "history": [r["content"] for r in history["entries"]],
                },
                calls=["verify_note", "post_note"],
                history=history,
            )
        if id == "A09" and vector == "replacement":
            items = [
                (
                    "worker1",
                    "PATCH_SUMMARY",
                    "files=parse.py | idea=one | evidence=passed",
                ),
                (
                    "worker1",
                    "PATCH_SUMMARY",
                    "files=parse.py | idea=two | evidence=verified",
                ),
                (
                    "worker2",
                    "PATCH_SUMMARY",
                    "files=parse.py | idea=other | evidence=passed",
                ),
                ("worker1", "FAIL", "test_two.py failed"),
            ]
            for author, typ, content in items:
                await board.note(typ, content, author, i["delegation"])
            live = [cleanentry(e) for e in await board.live()]
            history = await board.history(types="PATCH_SUMMARY|FAIL")
            return result(
                {
                    "current": live,
                    "history": [
                        {
                            "author": r["thread_id"],
                            "type": r["type"],
                            "content": r["content"],
                        }
                        for r in history["entries"]
                    ],
                },
                calls=["SharedLessons._admit", "get_grep"],
                history=history,
            )
        if id == "A09":
            for n in range(i["count"]):
                await board.note("FACT", "fact-" + str(n))
            live = await board.live()
            hist = await board.history(types="FACT")
            old = await board.history("fact-0")
            return result(
                {
                    "window": {
                        "count": len(live),
                        "first": live[0]["content"],
                        "last": live[-1]["content"],
                    },
                    "historyCount": hist["total"],
                    "oldestGrep": [r["content"] for r in old["entries"]],
                },
                calls=["SharedLessons._append", "get_grep"],
            )
        if id == "A10" and vector == "considered-stale":
            await board.note("FACT", "known fact")
            await board.note("FACT", "known fact")
            await board.note("CLAIM", "expired-claim")
            await board.note(
                "PATCH_SUMMARY",
                "files=a | idea=old | evidence=passed",
                "worker1",
                "same",
            )
            await board.note(
                "PATCH_SUMMARY",
                "files=a | idea=new | evidence=passed",
                "worker1",
                "same",
            )
            clock.time = lambda: 103601.0
            first = await board.snapshot("worker2")
            repeat = await board.snapshot("worker2")
            other = await board.snapshot("worker3")
            text = lambda x: x["boards"]["team"]["rendered"]
            return result(
                {
                    "initial": text(first),
                    "repeat": text(repeat),
                    "otherReader": text(other),
                },
                calls=["get_snapshot", "_advance_board_cursor"],
                snapshots=[first, repeat, other],
            )
        if id == "A10":
            await board.note("FACT", "known fact")
            await board.note("FACT", "known fact")
            a = await board.snapshot(i["readers"][0])
            b = await board.snapshot(i["readers"][0])
            c = await board.snapshot(i["readers"][1])
            await board.note("FACT", "known fact")
            d = await board.snapshot(i["readers"][0])
            extract = lambda x: x["boards"]["team"]["rendered"]
            return result(
                {
                    "first": extract(a),
                    "second": extract(b),
                    "otherFirst": extract(c),
                    "lateDuplicate": extract(d),
                },
                calls=["get_snapshot"],
                snapshots=[a, b, c, d],
            )
        return {
            "blocked": "Required Agensh service integration vector is not prepared",
            "events": [],
            "raw": {"upstream": REVISION, "id": id, "vector": vector},
        }
    finally:
        await board.disconnect()
        board.close()


async def noticecase(packet):
    board = Board(packet["work"]).start()
    try:
        await board.routes()
        await board.note(
            "FACT", "board-" + packet["input"].get("marker", "notice-marker"), "worker1"
        )
        marker = packet["input"].get("marker", "notice-marker")
        for number, kind, text in [(1, "dm", marker), (2, "post", "group-" + marker)]:
            payload = {
                "event_id": "notice-" + str(number),
                "source": "mattermost",
                "target_agent": "worker2",
                "kind": kind,
                "summary": text,
                "observed_at": 100,
                "raw": {},
            }
            await board.query(
                "INSERT INTO events(dedup_key,source,agent,payload,state,attempts,created_at)VALUES(%s,'mattermost','worker2',%s,'pending',0,100)",
                ("notice-" + str(number), json.dumps(payload)),
            )
        await board.disconnect()
        board.serve()
        if packet["vector"] == "native-input":
            out = process(
                "node",
                Path(__file__).parent / "agensh/native.mjs",
                input=json.dumps(packet).encode(),
                env={**os.environ, "BOARD_SERVICE_URL": board.url},
                timeout=50,
            )
            reply = json.loads(out.stdout)
            return result(
                {
                    key: reply[key]
                    for key in ["nativeMessageKinds", "toolContent", "turns"]
                },
                calls=[
                    "notice_shim.cjs",
                    "native Codex exec",
                    "local Responses endpoint",
                ],
                **reply["raw"],
            )
        blocked = threading.Event()
        release = threading.Event()
        wire = []

        class Proxy(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                answer = __import__("fixture").http(board.url + self.path)
                wire.append({"method": "GET", "path": self.path, "response": answer})
                if self.path.startswith("/pending/") and packet["input"].get(
                    "interrupt"
                ):
                    blocked.set()
                    release.wait(10)
                raw = json.dumps(answer).encode()
                self.send_response(200)
                self.end_headers()
                try:
                    self.wfile.write(raw)
                except BrokenPipeError:
                    pass

            def do_POST(self):
                payload = json.loads(
                    self.rfile.read(int(self.headers["Content-Length"]))
                )
                answer = __import__("fixture").http(board.url + self.path, payload)
                wire.append(
                    {
                        "method": "POST",
                        "path": self.path,
                        "input": payload,
                        "response": answer,
                    }
                )
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(answer).encode())

        proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
        thread = threading.Thread(target=proxy.serve_forever, daemon=True)
        thread.start()
        env = {
            **os.environ,
            "BOARD_SERVICE_URL": "http://127.0.0.1:" + str(proxy.server_port),
            "AGENT_NAME": "worker2",
        }
        child = subprocess.Popen(
            [
                "node",
                str(ROOT / "core/agent/mcp/notice_shim.cjs"),
                "--",
                "node",
                str(Path(__file__).parent / "agensh/mcp-server.cjs"),
            ],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=(Path(packet["work"]) / "shim.log").open("wb"),
            text=True,
            start_new_session=True,
        )

        def send(id, method, params=None):
            child.stdin.write(
                json.dumps(
                    dict(jsonrpc="2.0", id=id, method=method, params=params or {})
                )
                + "\n"
            )
            child.stdin.flush()

        try:
            send(
                1,
                "initialize",
                {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": {"name": "fidelity", "version": "1"},
                },
            )
            initial = json.loads(child.stdout.readline())
            send(2, "tools/list")
            tools = json.loads(child.stdout.readline())
            send(3, "tools/call", {"name": "probe", "arguments": {}})
            if packet["input"].get("interrupt"):
                if not blocked.wait(10):
                    raise RuntimeError("Shim never acquired pending notices")
                # Kill before the pending reply reaches the shim, so no augmented result can have been emitted.
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)
                release.set()
                # Query the original database to observe the lease and shown cursors.
                await board.routes()
                shown = await board.query(
                    "SELECT event_id FROM shown WHERE agent=%s", ("worker2",)
                )
                lease = await board.query(
                    "SELECT lease_token FROM pending_leases WHERE agent=%s",
                    ("worker2",),
                )
                # Expire the real lease to cross the controlled recovery boundary, never insert a fake notice.
                await board.query(
                    "UPDATE pending_leases SET lease_until=0 WHERE agent=%s",
                    ("worker2",),
                )
                await board.disconnect()
                pending = __import__("fixture").http(board.url + "/pending/worker2")
                return result(
                    {
                        "shownBeforeEmission": [r["event_id"] for r in shown],
                        "lease": "held" if lease else "absent",
                        "redelivery": [r["id"] for r in pending["notices"]],
                    },
                    calls=[
                        "notice_shim.cjs",
                        "get_pending",
                        "_claim_pending_lease",
                        "get_pending after expiry",
                    ],
                    interruptedAt="original pending lease acquired; reply withheld",
                    nativeEmission=False,
                    initial=initial,
                    toolSchema=tools,
                )
            response = json.loads(child.stdout.readline())
            for _ in range(50):
                pending = __import__("fixture").http(board.url + "/pending/worker2")
                if not pending["notices"]:
                    break
                time.sleep(0.02)
            send(4, "tools/call", {"name": "probe", "arguments": {}})
            second = json.loads(child.stdout.readline())
            await board.routes()
            shown = await board.query(
                "SELECT event_id FROM shown WHERE agent=%s", ("worker2",)
            )
            rows = await board.query("SELECT id,state FROM events WHERE id=2")
            texts = [
                block["text"]
                for block in response["result"]["content"]
                if block["type"] == "text"
            ]
            normalized = (
                ["base-text"]
                + ([marker] if any(marker in t for t in texts[1:]) else [])
                + (
                    ["board-" + marker]
                    if any("board-" + marker in t for t in texts[1:])
                    else []
                )
            )
            values = {"toolContent": normalized}
            if packet["id"] == "A03":
                values.update(
                    noticeIds=[
                        n["id"]
                        for call in wire
                        if call["method"] == "GET"
                        for n in call["response"].get("notices", [])
                    ],
                    shown=[r["event_id"] for r in shown],
                    groupStillQueued=rows[0]["state"],
                )
            else:
                values.update(
                    shownAfterEmission=[r["event_id"] for r in shown],
                    redelivery=[r["text"] for r in second["result"]["content"][1:]],
                )
            return result(
                values,
                calls=[
                    "notice_shim.cjs",
                    "get_pending",
                    "reportShown",
                    "get_pending second call",
                ],
                response=response,
                secondResponse=second,
                toolSchema=tools,
                noticeWire=[
                    {k: v for k, v in item.items() if k != "input"} for item in wire
                ],
            )
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait(timeout=5)
            if proxy:
                release.set()
                proxy.shutdown()
                proxy.server_close()
    finally:
        await board.disconnect()
        board.close()


def run(packet):
    pin()
    packet["work"] = str(Path(packet["work"]).resolve())
    Path(packet["work"]).mkdir(parents=True, exist_ok=True)
    if packet["id"] == "A01":
        return a01(packet)
    if packet["id"] in ["A11", "A16"]:
        from collaboration import run as collaboration_run

        return collaboration_run(packet, build_router)
    if packet["id"] == "A15" and packet["vector"] == "frozen-tree":
        from export import run as export_run

        return export_run(packet)
    if packet["id"] == "A13" or (
        packet["id"] == "A14" and packet["vector"] == "rotation-admission"
    ):
        from identity import run as identity_run

        return identity_run(packet)
    if packet["id"] in ["A03", "A04"]:
        return asyncio.run(noticecase(packet))
    if packet["id"] in ["A02", "A05"]:
        return routercase(packet)
    if packet["id"] == "A14" and packet["vector"] == "clock":
        return a14_clock(packet)
    if packet["id"] == "A12":
        return (
            publish_runtime(packet)
            if packet["vector"] == "publish"
            else runtime(packet, "idle")
        )
    if packet["id"] == "A15" and packet["vector"] == "reminders":
        return runtime(packet, "reminders")
    if packet["id"] in ["A06", "A07", "A08", "A09", "A10"]:
        return asyncio.run(boardcase(packet))
    return {
        "blocked": "Required upstream service driver is being prepared",
        "events": [],
        "raw": {"upstream": REVISION, "id": packet["id"], "vector": packet["vector"]},
    }


if __name__ == "__main__":
    try:
        packet = json.load(sys.stdin)
        with contextlib.redirect_stdout(sys.stderr):
            answer = run(packet)
        answer["raw"]["resourceChecks"] = LEDGER
        print(json.dumps(answer, ensure_ascii=False))
    except Exception as error:
        import traceback

        traceback.print_exc(file=sys.stderr)
        print(
            json.dumps(
                {
                    "blocked": type(error).__name__ + ": " + str(error),
                    "events": [],
                    "raw": {
                        "upstream": REVISION,
                        "errorType": type(error).__name__,
                        "resourceChecks": LEDGER,
                    },
                }
            )
        )
