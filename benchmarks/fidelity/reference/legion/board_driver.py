"""Legion's original local msgboard service, rule proxy and member tools."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
import os
from pathlib import Path
import time

from legion.harbor.config import BUILTIN
from legion.harbor.tools.runner import load_module

resource_module = load_module(BUILTIN / "resources/message_board.py")
Board = resource_module.Resource
Tools = load_module(BUILTIN / "tools/message_board.py")


class BoardDriver:
    def __init__(self, work, options=None):
        self.work = work
        self.board = Board(
            {
                "channels": ["general"],
                "wake": ["mention", "thread", "channel"],
                "rules": {
                    "max_len": 4000,
                    "min_post_gap": "5s",
                    "max_posts": 200,
                    "max_channels": 1,
                },
                **(options or {}),
            },
            state_dir=work / "board-state",
            agents=[],
            secrets=[],
        )
        self.calls = []
        self.names = [f"agent-{i:03d}" for i in range(1, 5)]

    async def start(self):
        await self.board.start()
        await self.board.add(self.names)
        return self

    @contextmanager
    def context(self, name):
        binding = self.board.bind(name)
        env = {**binding["env"]}
        mounts = binding.get("mounts", [])
        if mounts:
            env["MSGBOARD_SOCKET"] = mounts[0]["source"]
        saved = {k: os.environ.get(k) for k in env}
        unread = Tools.UNREAD_DIR
        try:
            os.environ.update(env)
            Tools.UNREAD_DIR = self.work / name / "unread"
            yield
        finally:
            Tools.UNREAD_DIR = unread
            for k, value in saved.items():
                if value is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = value

    def call(self, actor, operation, **kwargs):
        with self.context(actor):
            try:
                value = getattr(Tools, operation)(**kwargs)
            except Exception as error:
                self.calls.append(
                    {
                        "actor": actor,
                        "operation": operation,
                        "input": kwargs,
                        "error": str(error),
                        "type": type(error).__name__,
                    }
                )
                return {"error": str(error), "type": type(error).__name__}
        self.calls.append(
            {"actor": actor, "operation": operation, "input": kwargs, "result": value}
        )
        return value

    def clean(self, result):
        if "error" in result:
            return result
        if "messages" in result:
            return {
                "messages": [
                    {
                        "id": m["id"],
                        "author": m["sender"]["external_id"],
                        "text": m["body"],
                        "replyTo": m["reply_to"],
                    }
                    for m in result["messages"]
                ],
                "next": result["next_cursor"],
                "more": result.get("has_more", False),
            }
        if "sender" in result:
            return {
                "id": result["id"],
                "author": result["sender"]["external_id"],
                "text": result["body"],
                "replyTo": result["reply_to"],
            }
        return result

    async def close(self):
        path = self.board.socket_directory.name if self.board.socket_directory else None
        proxies = [str(path) for _, path in self.board.proxies.values()]
        await self.board.stop()
        return {
            "processExit": self.board.process.returncode if self.board.process else 0,
            "socketGone": not path or not Path(path).exists(),
            "proxiesGone": all(not Path(p).exists() for p in proxies),
        }


async def cursors(work, inputs):
    # The second-channel probe is an explicit component configuration, separate
    # from the Team@4 single-channel rule checked in L12.
    options = {
        "channels": ["general", "other"],
        "rules": {
            "max_len": 4000,
            "min_post_gap": "5s",
            "max_posts": 200,
            "max_channels": 2,
        },
    }
    driver = await BoardDriver(work, options).start()
    try:
        outputs = []
        for action in inputs["actions"]:
            name = action["actor"]
            op = action["op"]
            args = action.get("args", {})
            result = driver.call(name, op, **args)
            outputs.append(
                {"actor": name, "operation": op, "result": driver.clean(result)}
            )
        payload = {
            "events": [{"key": "readWaitHistory", "value": outputs}],
            "raw": {
                "source": "Resource.start/provision/bind and original message_board.read/wait/post against real local msgboard subprocess + DB",
                "calls": driver.calls,
                "componentOverride": "second channel allowed solely to examine channel cursor isolation",
            },
        }
        return payload
    finally:
        cleanup = await driver.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup
        if (
            not all(cleanup[k] for k in ("socketGone", "proxiesGone"))
            or cleanup["processExit"] is None
        ):
            raise RuntimeError("Board resource cleanup incomplete")


async def notifications(work, inputs):
    driver = await BoardDriver(work).start()
    observed = []
    task = asyncio.create_task(
        driver.board.watch(
            lambda actor, kind, data: observed.append(
                {"actor": actor, "kind": kind, "data": data}
            )
        )
    )
    try:
        # Wait until the true activity watcher has established its initial cursor.
        await asyncio.sleep(0.08)
        messages = []
        observations = []
        for action in inputs["actions"]:
            if action["op"] == "post":
                args = dict(action["args"])
                if isinstance(args.get("reply_to"), str):
                    args["reply_to"] = messages[
                        int(args["reply_to"].split("-")[-1]) - 1
                    ]["id"]
                result = driver.call(action["actor"], "post", **args)
                if "error" in result:
                    raise RuntimeError(str(result))
                messages.append(result)
                deadline = time.monotonic() + 5
                while not any(x["data"]["msg_id"] == result["id"] for x in observed):
                    if time.monotonic() > deadline:
                        raise RuntimeError(
                            "Real board watcher missed committed message"
                        )
                    await asyncio.sleep(0.01)
                observations.append(
                    {
                        "message": result["id"],
                        "notices": [
                            {
                                "actor": x["actor"],
                                "kind": x["kind"],
                                "message": x["data"]["msg_id"],
                                "thread": x["data"]["thread"],
                                "from": x["data"]["from"],
                            }
                            for x in observed
                            if x["data"]["msg_id"] == result["id"]
                        ],
                    }
                )
            elif action["op"] == "read":
                driver.call(action["actor"], "read", unread=True)
        payload = {
            "events": [{"key": "routedNotifications", "value": observations}],
            "raw": {
                "source": "original Resource.watch _fan_out against original local msgboard service",
                "calls": driver.calls,
                "notices": observed,
            },
        }
        return payload
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        cleanup = await driver.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup


def rules(inputs):
    from legion.comms.tools import check_content, check_rate, Refused
    from legion.models import CommsRules

    limits = CommsRules(max_len=4000, min_post_gap="5s", max_posts=200, max_channels=1)
    outputs = []
    for case in inputs["probes"]:
        text = case.get("text", case.get("char", "x") * case.get("length", 1))
        try:
            check_content(limits, text, "new")
            check_rate(
                limits, case.get("posts", 0), case.get("last"), case.get("now", 100)
            )
            answer = "accepted"
        except Refused as error:
            answer = error.rule
        outputs.append(
            {
                "name": case["name"],
                "characters": len(text),
                "bytes": len(text.encode()),
                "outcome": answer,
            }
        )
    return {
        "events": [{"key": "contentAndRate", "value": outputs}],
        "raw": {
            "source": "original legion.comms.tools.check_content and check_rate with original Team@4 rules",
            "probes": inputs["probes"],
        },
    }


class ProxyClock:
    def __init__(self, base):
        self.base = base
        self.now = 100000.0

    def time(self):
        return self.now

    def __getattr__(self, name):
        return getattr(self.base, name)


async def proxy_rules(work, inputs):
    driver = await BoardDriver(work).start()
    clock = ProxyClock(resource_module.time)
    original = resource_module.time
    resource_module.time = clock
    try:
        observed = []
        for action in inputs["actions"]:
            clock.now = 100000 + action.get("at", 0)
            result = driver.call(
                action["actor"], action["op"], **action.get("args", {})
            )
            made = driver.board.made.get(action["actor"], {})
            if action.get("observe", True):
                outcome = (
                    "accepted"
                    if "error" not in result
                    else (
                        "min_post_gap"
                        if "min_post_gap" in result["error"]
                        else "max_posts"
                        if "max_posts" in result["error"]
                        else "max_channels"
                        if "channel limit" in result["error"]
                        else "max_len"
                        if "max_len" in result["error"]
                        else "empty"
                        if "text is empty" in result["error"]
                        else "unexpected_error"
                    )
                )
                observed.append(
                    {
                        "name": action["name"],
                        "actor": action["actor"],
                        "outcome": outcome,
                        "committedPosts": made.get("posts", 0),
                    }
                )
        pages = []
        stored = {}
        after = 0
        while True:
            final = driver.call("agent-004", "read", limit=100, after=after)
            if "error" in final:
                raise RuntimeError("Cannot independently read stored board messages")
            pages.append(final)
            for message in final["messages"]:
                author = message["sender"]["external_id"]
                stored[author] = stored.get(author, 0) + 1
            if not final.get("has_more"):
                break
            after = final["next_cursor"]
        counters = {
            actor: state.get("posts", 0) for actor, state in driver.board.made.items()
        }
        if any(stored.get(actor, 0) != count for actor, count in counters.items()):
            raise RuntimeError(
                "Per-member post counter disagrees with actual stored messages"
            )
        payload = {
            "events": [
                {"key": "proxyOutcomes", "value": observed},
                {"key": "storedCount", "value": stored.get("agent-001", 0)},
            ],
            "raw": {
                "source": "original Resource.forward and rule proxy, actual msgboard server and DB; only resource wall clock is controlled",
                "calls": driver.calls,
                "storedPages": pages,
                "storedByAuthor": stored,
                "memberPostCounters": counters,
            },
        }
        return payload
    finally:
        resource_module.time = original
        cleanup = await driver.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup


async def waiting(work, inputs):
    """Run the actual blocking wait in its own tool process, preserving per-Trial state."""
    import json
    import sys

    driver = await BoardDriver(work).start()
    waiter = None
    try:
        actor = inputs["reader"]
        binding = driver.board.bind(actor)
        env = {
            **os.environ,
            **binding["env"],
            "PYTHONPATH": str(Path(resource_module.__file__).parents[4]),
        }
        if binding.get("mounts"):
            env["MSGBOARD_SOCKET"] = binding["mounts"][0]["source"]
        # Import exactly the same locked tool module as the ordinary portable runner.
        source = Path(Tools.__file__)
        code = (
            "import importlib.util,json; from pathlib import Path; s=importlib.util.spec_from_file_location('original_board_tool',"
            + repr(str(source))
            + "); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.UNREAD_DIR=Path("
            + repr(str(work / actor / "unread"))
            + "); print(json.dumps(m.wait(unread=True,timeout="
            + str(inputs["timeout"])
            + ")),flush=True)"
        )
        waiter = await asyncio.create_subprocess_exec(
            sys.executable,
            "-B",
            "-c",
            code,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        # The lock is created before the HTTP long poll starts; another interpreter
        # avoids process-global environment or cursor changes during the pending call.
        lock = work / actor / "unread/1.lock"
        deadline = asyncio.get_running_loop().time() + 5
        while not lock.exists():
            if waiter.returncode is not None:
                raise RuntimeError("Original wait exited before starting")
            if asyncio.get_running_loop().time() > deadline:
                raise RuntimeError("Original wait never entered unread cursor section")
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.1)
        pending = waiter.returncode is None
        posted = driver.call(inputs["writer"], "post", text=inputs["text"])
        stdout, stderr = await asyncio.wait_for(
            waiter.communicate(), inputs["timeout"] + 5
        )
        if waiter.returncode:
            raise RuntimeError("Original wait failed: " + stderr.decode())
        received = json.loads(stdout)
        after = driver.call(actor, "read", unread=True)
        peer = driver.call(inputs["peer"], "read", unread=True)
        timeout = driver.call(
            actor, "wait", unread=True, timeout=inputs["emptyTimeout"]
        )
        payload = {
            "events": [
                {
                    "key": "waitArrival",
                    "value": {
                        "pendingBeforePost": pending,
                        "post": driver.clean(posted),
                        "returned": driver.clean(received),
                        "sameMemberRead": driver.clean(after),
                        "independentMemberRead": driver.clean(peer),
                        "emptyTimeout": driver.clean(timeout),
                    },
                }
            ],
            "raw": {
                "source": "Actual original message_board.wait in an independent interpreter, actual local msgboard service, later original post through author-specific proxy",
                "waitStdout": stdout.decode(),
                "waitStderr": stderr.decode(),
                "calls": driver.calls,
            },
        }
        return payload
    finally:
        if waiter and waiter.returncode is None:
            waiter.terminate()
            await waiter.wait()
        cleanup = await driver.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup


async def tool_behavior(work, inputs):
    """Call the exact pinned public tool functions against their actual service."""
    driver = await BoardDriver(work).start()
    clock = ProxyClock(resource_module.time)
    original = resource_module.time
    resource_module.time = clock
    payload = None
    try:
        outputs = []
        for step in inputs['actions']:
            clock.now = 100000 + step['at'] / 1000
            result = driver.call(step['actor'], step['op'], **step['args'])
            row = dict(actor=step['actor'], operation=step['op'], input=step['args'])
            if 'error' in result:
                row.update(outcome='invalid_timeout' if 'timeout must be' in result['error'] else 'invalid_page', page=None)
            elif step['op'] == 'post':
                row.update(outcome='accepted', post=dict(id=result['id'], replyTo=result['reply_to']))
            else:
                messages=[]
                for message in result['messages']:
                    if isinstance(message, str):
                        messages.append(message)
                        continue
                    value=dict(id=message['id'],seq=message['seq'],author=message['sender']['external_id'],text=message['body'],replyTo=message['reply_to'])
                    if 'reason' in message:
                        value.update(reason=message['reason'],unread=message['unread'],channel=message['channel']['name'],channelKind=message['channel']['kind'])
                    messages.append(value)
                row.update(outcome='accepted',page=dict(messages=messages,next_cursor=result['next_cursor'],has_more=result['has_more']))
            outputs.append(row)
        payload=dict(events=[dict(key='boardBehavior',value=outputs)],raw=dict(calls=driver.calls,source='pinned message_board read/wait/post, real msgboard service and per-member unread files'))
        return payload
    finally:
        resource_module.time=original
        cleanup=await driver.close()
        if payload is not None:
            payload['raw']['cleanup']=cleanup
