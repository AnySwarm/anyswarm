"""Controlled collaboration probes through real upstream services and native transport."""

from __future__ import annotations
import asyncio, base64, json, os, sys
from pathlib import Path
from fixture import ROOT, LEDGER, process, module
from services import Services
from identity import put, git_environment


def probe(source, work, text="<B>X</B>"):
    path = Path(work) / "probe.py"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source + "\nprint(convert(" + repr(text) + "))\n")
    return process("python3", path).stdout.decode().strip()


def run(packet, build_router):
    work = Path(packet["work"])
    stack = Services(work / "services")
    proof = {
        "service": "original full collaboration path",
        "requested": True,
        "removed": False,
    }
    LEDGER.append(proof)
    answer = None
    try:
        stack.start()
        dist = build_router(work)
        task = packet["input"].get("task", "conversion")
        baseline = packet["input"].get(
            "baselineSource", "def convert(text):\n    return text\n"
        )
        first = put(stack, "converter.py", baseline)
        before = probe(
            baseline, work / "before", packet["input"].get("probeText", "<B>X</B>")
        )
        old = stack.identityService.current("worker1")
        peer = stack.identityService.current("worker2")
        predecessor = packet["input"].get(
            "predecessorSource",
            baseline + "\ndef normalize(text):\n    return text.lower()\n",
        )
        if packet["id"] == "A11":
            stack.api(
                "POST",
                stack.giturl + "/api/v1/repos/team/main/branches",
                {"new_branch_name": "peer-evidence", "old_branch_name": "main"},
                "token " + stack.git_token,
            )
            put(
                stack,
                "converter.py",
                predecessor,
                sha=first["content"]["sha"],
                branch="peer-evidence",
            )
            contribution = stack.api(
                "GET",
                stack.giturl + "/api/v1/repos/team/main/branches/peer-evidence",
                auth="token " + stack.git_token,
            )["commit"]["id"]
            receiver = old
            cherry = True
            marker = "peer-conversion-object"
        else:
            published = put(
                stack, "converter.py", predecessor, sha=first["content"]["sha"]
            )
            contribution = stack.api(
                "GET",
                stack.giturl + "/api/v1/repos/team/main/branches/main",
                auth="token " + stack.git_token,
            )["commit"]["id"]
            # The original service retires the old identity and provisions a fresh account.
            receiver = stack.identityService.rotate("worker1", "handover-checkpoint")
            cherry = False
            marker = "predecessor-conversion-object"
        note = (
            "files=converter.py | idea="
            + marker
            + " "
            + contribution
            + " | evidence=python probe returns <B>X</B>"
        )

        async def board():
            await stack.db.routes()
            result = await stack.db.note(
                "SUGGESTION" if cherry else "PATCH_SUMMARY",
                note,
                "worker2" if cherry else "worker1",
            )
            await stack.db.disconnect()
            return result

        admitted = asyncio.run(board())
        if admitted.get("status") != "admitted":
            raise RuntimeError("Collaboration note was not admitted: " + str(admitted))
        stack.db.serve()
        # The real Mattermost service carries the private suggestion; original listener ingests it.
        dm = stack.api(
            "POST",
            stack.mmurl + "/api/v4/channels/direct",
            [peer["mattermost_id"], receiver["mattermost_id"]],
            "Bearer " + peer["mattermost_token"],
        )
        dmMarker = "peer-build-repro"
        message = (
            dmMarker
            + ": "
            + marker
            + " "
            + contribution
            + "; run python converter probe; use normalize before replacing bold markers."
        )
        post = stack.api(
            "POST",
            stack.mmurl + "/api/v4/posts",
            {"channel_id": dm["id"], "message": message},
            "Bearer " + peer["mattermost_token"],
        )
        config = {
            **packet,
            "identity": receiver,
            "giturl": stack.giturl,
            "mmurl": stack.mmurl,
            "boardurl": stack.db.url,
            "commit": contribution,
            "contribution": marker,
            "dmMarker": dmMarker,
            "cherryPick": cherry,
            "peer": peer,
            "dmChannel": dm["id"],
            "dmText": message,
        }
        native = process(
            "node",
            Path(__file__).parent / "collaboration-native.mjs",
            input=json.dumps(config).encode(),
            env={
                **os.environ,
                "AGENSH_ROUTER_DIST": str(dist),
                "MYSQL_DSN": stack.db.dsn,
            },
            timeout=180,
        )
        response = json.loads(native.stdout)
        if not all(
            response.get(k)
            for k in ["nativeRead", "privateRead", "fetched", "nativeChanged"]
        ):
            raise RuntimeError(
                "Required native collaboration action was not observed: "
                + json.dumps(
                    {
                        k: response.get(k)
                        for k in [
                            "nativeRead",
                            "privateRead",
                            "fetched",
                            "nativeChanged",
                        ]
                    }
                )
            )
        current = stack.api(
            "GET",
            stack.giturl + "/api/v1/repos/team/main/contents/converter.py",
            auth="token " + stack.git_token,
        )
        source = base64.b64decode(current["content"]).decode()
        after = probe(
            source, work / "after", packet["input"].get("probeText", "<B>X</B>")
        )
        head = stack.api(
            "GET",
            stack.giturl + "/api/v1/repos/team/main/branches/main",
            auth="token " + stack.git_token,
        )["commit"]["id"]
        stale = (
            stack.status(stack.giturl + "/api/v1/user", "token " + old["gitea_token"])
            if not cherry
            else None
        )
        if cherry:
            # Real Git rejects a stale, conflicting edit made against the pre-suggestion source.
            staleDir = work / "stale"
            env = git_environment(stack, peer)
            process("git", "clone", stack.giturl + "/team/main.git", staleDir, env=env)
            process("git", "-C", staleDir, "config", "user.name", peer["username"])
            process("git", "-C", staleDir, "config", "user.email", "peer@agensh.local")
            process(
                "git", "-C", staleDir, "checkout", "--detach", first["commit"]["sha"]
            )
            (staleDir / "converter.py").write_text(
                "def convert(text):\n    return text.upper()\n"
            )
            process("git", "-C", staleDir, "add", "converter.py")
            process(
                "git", "-C", staleDir, "commit", "-m", "outdated conflicting conversion"
            )
            oldCommit = (
                process("git", "-C", staleDir, "rev-parse", "HEAD")
                .stdout.decode()
                .strip()
            )
            process("git", "-C", staleDir, "checkout", "main")
            import subprocess

            conflict = subprocess.run(
                ["git", "-C", str(staleDir), "cherry-pick", oldCommit],
                capture_output=True,
            )
            values = {
                "messages": (["private-repro"] if response["privateRead"] else [])
                + (["public-suggestion"] if response["nativeRead"] else []),
                "before": before,
                "after": after,
                "stale": "merge-conflict"
                if conflict.returncode and b"CONFLICT" in conflict.stdout
                else "merged"
                if not conflict.returncode
                else "other-error",
                "acceptRequired": any(
                    "accept" == x.get("name") for x in response["raw"]["answers"]
                ),
            }
        else:
            ablated = probe(
                source.replace("return text.lower()", "return text"),
                work / "ablated",
                packet["input"].get("probeText", "<B>X</B>"),
            )
            values = {
                "newMemberRead": "native-public-input"
                if response["nativeRead"]
                else "absent",
                "fetched": "git-object" if response["fetched"] else "absent",
                "newCommit": "continuation" if head != contribution else "unchanged",
                "before": before,
                "after": after,
                "ablated": ablated,
                "released": False,
            }
        answer = {
            "events": [{"key": k, "value": v} for k, v in values.items()],
            "raw": {
                "upstream": "b1b4a11e67d5dae759240b56c2babbbbf1344f73",
                "task": task,
                "controlledLocalProbe": "case-preserving bold conversion with predecessor lowercase helper",
                "contributionCommit": contribution,
                "continuationCommit": head,
                "noteAdmission": admitted,
                "dmPost": post["id"],
                "staleAuth": stale,
                "native": response,
            },
        }
    finally:
        stack.close()
        proof["removed"] = stack.closed
        if answer and packet["id"] == "A16":
            answer["events"][-1]["value"] = stack.closed
    return answer
