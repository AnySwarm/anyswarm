#!/usr/bin/env python3
"""Execute independently pinned Legion components with controlled external inputs."""

from __future__ import annotations
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys

REVISION = "0a195b7c72e176e56b66aad9544192f91da046db"


async def main(packet):
    root = Path(os.environ["LEGION_REF"]).resolve(strict=True)
    revision = subprocess.check_output(
        ["git", "-C", str(root), "rev-parse", "HEAD"], text=True
    ).strip()
    if revision != REVISION:
        raise ValueError("Legion reference revision mismatch")
    if subprocess.check_output(["git", "-C", str(root), "status", "--porcelain"]):
        raise ValueError("Legion reference must be clean")
    sys.path.insert(0, str(root / "src"))
    sys.path.insert(0, str(Path(__file__).parent / "legion"))
    from controller_driver import Controller

    # Local helper lives in a distinct package so it cannot shadow upstream legion.
    if packet["id"] == "L02" and packet["vector"] == "boardBehavior":
        from board_driver import tool_behavior
        return await tool_behavior(Path(packet["work"]), packet["input"])
    if packet["id"] == "L02" and packet["vector"] == "dirtySync":
        from git_driver import dirty_sync
        return await dirty_sync(Path(packet["work"]), packet["input"])
    if packet["id"] in ["L01", "L02", "L13", "L14"]:
        from git_driver import initial, selective, merging, tool_surface

        driver = {
            "L01": initial,
            "L02": tool_surface,
            "L13": selective,
            "L14": merging,
        }[packet["id"]]
        return await driver(Path(packet["work"]), packet["input"])
    if packet["id"] in ["L06", "L08", "L12"]:
        from board_driver import cursors, notifications, rules, proxy_rules, waiting

        if packet["id"] == "L12":
            if packet["vector"] == "boundaries":
                return rules(packet["input"])
            return await proxy_rules(Path(packet["work"]), packet["input"])
        if packet["id"] == "L06":
            if packet["vector"] == "waitingArrival":
                return await waiting(Path(packet["work"]), packet["input"])
            return await cursors(Path(packet["work"]), packet["input"])
        if packet["id"] == "L08":
            return await notifications(Path(packet["work"]), packet["input"])
    if packet["id"] == "L18" and packet["vector"] == "nativeWorkers":
        from native import run

        return await run(root, packet)
    if packet["id"] == "L18":
        from combined import run

        return await run(root, packet)
    if packet["id"] == "L11" and packet["vector"] in ["ordinaryWake", "ordinaryRefusal", "noticeWindow", "wakeWindow", "retainedRefusal"]:
        from notice_driver import notice_lifecycle
        return await notice_lifecycle(root, Path(packet["work"]), packet)
    if packet["id"] == "L11" and packet["vector"] == "executorRejection":
        from scenarios import executor_rejection
        return await executor_rejection(root, Path(packet['work']), packet['input'])
    if packet["id"] == "L03":
        from scenarios import configuration

        return configuration(root)
    if packet["id"] == "L17" and packet["vector"] == "independentBuilds":
        from combined import run

        result = await run(root, packet)
        delivery = result["events"][1]["value"]
        result["events"] = [
            {
                "key": "finalBuilds",
                "value": {
                    key: delivery[key]
                    for key in ["finals", "sameFinalTree", "finalFiles"]
                },
            }
        ]
        return result
    if packet["id"] in ["L05", "L07", "L09", "L10", "L11", "L15", "L16", "L17"]:
        from scenarios import run

        return await run(root, packet)
    controller = Controller(
        root, Path(packet["work"]), packet["input"].get("members", 4)
    )
    try:
        await controller.start()
        for row in controller.commands[:]:
            if row["command"]["kind"] == "prompt":
                await controller.deliver(row["command"]["agent"], row["command"])
        if packet["id"] == "L04":
            observed = []
            for event in packet["input"]["events"]:
                controller.clock.set(event["at"])
                if event["kind"] == "worker_complete":
                    await controller.complete("agent-002")
                elif event["kind"] == "top_level_post":
                    # Controller-side resource observation. Actual Board route tested separately.
                    await controller.custom(
                        "agent-002",
                        [
                            (
                                "resource",
                                {
                                    "resource": "message_board",
                                    "kind": "channel",
                                    "data": {
                                        "msg_id": 1,
                                        "channel": "general",
                                        "from": "agent-001",
                                    },
                                },
                            )
                        ],
                    )
                for command in await controller.tick(event["at"]):
                    if command["kind"] == "prompt":
                        await controller.deliver(command["agent"], command)
                if event["kind"] == "tick":
                    observed.append(
                        {
                            "at": event["at"],
                            "prompts": [
                                p
                                for p in controller.prompt_rows()
                                if p["agent"] == "agent-002" and p["at"] > 0
                            ],
                        }
                    )
            events = [
                {"key": "promptsByTick", "value": observed},
                {"key": "memberCount", "value": len(controller.members)},
            ]
            return {"events": events, "raw": controller.raw()}
        raise ValueError("Unimplemented reference case " + packet["id"])
    finally:
        await controller.close()


if __name__ == "__main__":
    try:
        import contextlib

        packet = json.load(sys.stdin)
        with contextlib.redirect_stdout(sys.stderr):
            result = asyncio.run(main(packet))
        print(json.dumps(result))
    except (ImportError, FileNotFoundError) as error:
        print(
            json.dumps(
                {
                    "blocked": str(error),
                    "events": [],
                    "raw": {"cause": type(error).__name__},
                }
            )
        )
