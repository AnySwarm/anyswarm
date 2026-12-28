"""Compose the real upstream Loop, Board and Git services in one Team@4 session."""

from __future__ import annotations
import asyncio
from pathlib import Path
import subprocess
import sys
from controller_driver import Controller
from board_driver import BoardDriver
from git_driver import Workspace


async def run(root, packet):
    work = Path(packet["work"])
    inputs = packet["input"]
    controller = Controller(root, work / "control")
    ws = await Workspace(work / "repo").start({"REFERENCE.md": inputs["reference"]})
    board = await BoardDriver(work / "messages").start()
    notices = []
    watch = asyncio.create_task(
        board.board.watch(lambda actor, kind, data: notices.append((actor, kind, data)))
    )
    try:
        await controller.start()
        for row in controller.commands[:]:
            if row["command"]["kind"] == "prompt":
                await controller.deliver(row["command"]["agent"], row["command"])
        for name in ws.names:
            await ws.tool(name, "attach")
        a, b = inputs["authors"]
        for file, text in inputs["firstPatch"].items():
            ws.write(
                a,
                file,
                text.replace("$VALUE", str(int(inputs["value"]))),
                file in inputs["executableFiles"],
            )
        first = await ws.tool(
            a,
            "commit",
            files=list(inputs["firstPatch"]),
            message=inputs["firstMessage"],
        )
        await ws.tool(a, "publish")
        controller.clock.set(60000)
        for name in controller.members:
            await controller.complete(name)
        await controller.tick(60000)
        await asyncio.sleep(0.08)
        controller.clock.set(100000)
        posted = board.call(a, "post", text=inputs["post"])
        deadline = asyncio.get_running_loop().time() + 5
        while not notices:
            if asyncio.get_running_loop().time() > deadline:
                raise RuntimeError("Actual Board watch missed peer post")
            await asyncio.sleep(0.01)
        for actor, kind, data in notices:
            await controller.resource(actor, kind, data)
        await controller.tick(100000)
        wake = await controller.tick(102000)
        delivered = []
        for command in wake:
            if command["kind"] == "prompt":
                await controller.deliver(command["agent"], command)
                delivered.append(
                    {
                        "actor": command["agent"],
                        "round": command["loop"]["round"],
                        "why": command["loop"]["why"],
                    }
                )
        peer = board.call(b, "read", unread=True)
        await ws.tool(b, "sync")
        saw = (ws.folder[b] / "values.py").read_text()
        for file, text in inputs["secondPatch"].items():
            ws.write(
                b,
                file,
                text.replace("$ADD", str(int(inputs["add"]))),
                file in inputs["executableFiles"],
            )
        await ws.tool(
            b,
            "commit",
            files=list(inputs["secondPatch"]),
            message=inputs["secondMessage"],
        )
        second = await ws.tool(b, "publish")
        controller.clock.set(103000)
        await controller.complete(b)
        await controller.tick(103000)
        controller.clock.set(7200000)
        finals = await controller.tick(7200000)
        final_results = []
        for command in finals:
            if (
                command["kind"] != "prompt"
                or command.get("loop", {}).get("kind") != "final"
            ):
                continue
            name = command["agent"]
            await controller.deliver(name, command)
            sync = await ws.tool(name, "sync")
            built = await asyncio.to_thread(
                subprocess.run,
                ["sh", "./compile.sh"],
                cwd=ws.folder[name],
                capture_output=True,
                text=True,
                timeout=30,
            )
            executed = await asyncio.to_thread(
                subprocess.run,
                [sys.executable, "-B", "./executable"],
                cwd=ws.folder[name],
                capture_output=True,
                text=True,
                timeout=10,
            )
            final_results.append(
                {
                    "actor": name,
                    "sync": sync["ok"],
                    "buildExit": built.returncode,
                    "exit": executed.returncode,
                    "stdout": executed.stdout,
                    "tree": ws.git(name, "rev-parse", "HEAD^{tree}").stdout.strip(),
                }
            )
            await controller.complete(name)
        await controller.tick(7201000)
        third = await ws.clone("third-workspace")
        build = await asyncio.to_thread(
            subprocess.run,
            ["sh", "compile.sh"],
            cwd=third,
            capture_output=True,
            text=True,
            timeout=30,
        )
        result = await asyncio.to_thread(
            subprocess.run,
            [sys.executable, "-B", "executable"],
            cwd=third,
            capture_output=True,
            text=True,
            timeout=10,
        )
        (third / inputs["ablationPath"]).unlink()
        ablated_build = await asyncio.to_thread(
            subprocess.run,
            ["sh", "compile.sh"],
            cwd=third,
            capture_output=True,
            text=True,
            timeout=30,
        )
        ablated = await asyncio.to_thread(
            subprocess.run,
            [sys.executable, "-B", "executable"],
            cwd=third,
            capture_output=True,
            text=True,
            timeout=10,
        )
        head = ws.remote_files()
        facts = {
            "members": ws.names,
            "noticeRecipients": [{"actor": n, "kind": k} for n, k, _ in notices],
            "actualWake": delivered,
            "peerRead": board.clean(peer),
            "peerSource": saw,
            "publishAccepted": second["ok"],
            "finals": final_results,
            "sameFinalTree": len({r["tree"] for r in final_results}) == 1,
            "independentBuild": build.returncode,
            "independentExit": result.returncode,
            "independentStdout": result.stdout,
            "ablatedBuild": ablated_build.returncode,
            "ablatedExit": ablated.returncode,
            "ablatedError": "ModuleNotFoundError"
            if "ModuleNotFoundError" in ablated.stderr
            else ablated.stderr,
            "finalFiles": head,
            "loopStatus": await controller.view(),
        }
        interaction = {
            k: facts[k]
            for k in [
                "members",
                "noticeRecipients",
                "actualWake",
                "peerRead",
                "publishAccepted",
                "loopStatus",
            ]
        }
        delivery = {k: v for k, v in facts.items() if k not in interaction}
        payload = {
            "events": [
                {"key": "interaction", "value": interaction},
                {"key": "delivery", "value": delivery},
            ],
            "raw": {
                "controller": controller.raw(),
                "workspace": ws.raw(),
                "boardCalls": board.calls,
                "softInstructionDeviations": [
                    "Controlled first patch is published before the full task can build.",
                    "The local ablation executable imports loose values.py, contrary to the original standalone-bundle soft instruction.",
                ],
                "referenceContribution": first,
                "actualFinals": finals,
                "ablation": {"stdout": ablated.stdout, "stderr": ablated.stderr},
                "substitution": "Workers are controlled event producers in this component composition. The native Worker/client chain is evaluated separately.",
            },
        }
        return payload
    finally:
        watch.cancel()
        try:
            await watch
        except asyncio.CancelledError:
            pass
        cleanup = {"git": await ws.close(), "board": await board.close()}
        await controller.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup
