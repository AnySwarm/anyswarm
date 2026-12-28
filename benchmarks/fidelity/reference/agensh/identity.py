"""Observed original identity and workspace behavior against real local services."""

from __future__ import annotations
import base64, contextlib, json, os, sys, tarfile, types, urllib.error
from pathlib import Path
from fixture import ROOT, module, process, LEDGER
from services import Services


def put(stack, path, content, author=None, branch="main", sha=None):
    current = author or {"gitea_token": stack.git_token}
    payload = {
        "content": base64.b64encode(content.encode()).decode(),
        "message": "fixture publication",
        "branch": branch,
    }
    if sha:
        payload["sha"] = sha
    return stack.api(
        "PUT" if sha else "POST",
        stack.giturl + "/api/v1/repos/team/main/contents/" + path,
        payload,
        "token " + current["gitea_token"],
    )


def git_environment(stack, user):
    return {
        **os.environ,
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_CONFIG_COUNT": "2",
        "GIT_CONFIG_KEY_0": "credential.helper",
        "GIT_CONFIG_VALUE_0": "",
        "GIT_CONFIG_KEY_1": "http.extraHeader",
        "GIT_CONFIG_VALUE_1": "Authorization: Basic "
        + base64.b64encode(
            (user["username"] + ":" + user["gitea_token"]).encode()
        ).decode(),
    }


def run(packet):
    stack = Services(Path(packet["work"]) / "services")
    proof = {
        "service": "Agensh original identities + Gitea/Mattermost",
        "requested": True,
        "removed": False,
    }
    LEDGER.append(proof)
    answer = None
    try:
        stack.start()
        r = __import__("run_control")
        start = packet["input"].get("start", 100000)
        duration = packet["input"].get("duration", 3600)
        cutoff = start + max(0, duration - 900) * 1000
        clock = types.SimpleNamespace(time=lambda: (start + 1000000) / 1000)
        path = Path(packet["work"]) / "run.json"
        r.write_control(path, start, duration)
        os.environ["AGENSH_RUN_CONTROL_FILE"] = str(path)
        r.time = clock
        stack.identity.time = clock
        if packet["id"] == "A14":
            # Two early retirements in another slot precede the late-connect fixture.
            early1 = stack.identityService.rotate("worker2", "early-one")
            clock.time = lambda: (start + 1100000) / 1000
            early2 = stack.identityService.rotate("worker2", "early-two")
            clock.time = lambda: (cutoff - 1) / 1000
            first = stack.identityService.rotate("worker1", "before-cutoff")
            clock.time = lambda: cutoff / 1000
            at = stack.identityService.rotate("worker3", "at-cutoff")
            clock.time = lambda: (cutoff + 1) / 1000
            after = stack.identityService.rotate("worker4", "after-cutoff")
            again = stack.identityService.rotate("worker1", "before-cutoff")
            values = {
                "first": {
                    "before": "admitted" if not first.get("retired") else "retired",
                    "at": "retired" if at.get("retired") else "admitted",
                    "after": "retired" if after.get("retired") else "admitted",
                },
                "delayedConnect": r.admitted(first, path),
                "retry": "same-account"
                if again["username"] == first["username"]
                else "new-account",
                "secondRetirement": "admitted"
                if early2["username"] != early1["username"]
                and not early2.get("retired")
                else "rejected",
            }
            answer = {
                "events": [{"key": k, "value": v} for k, v in values.items()],
                "raw": {
                    "upstream": "b1b4a11e67d5dae759240b56c2babbbbf1344f73",
                    "calls": ["Identities.rotate", "run_control.admitted"],
                    "rotations": [
                        {
                            "worker": i["worker"],
                            "username": i["username"],
                            "admittedAtMs": i.get("admitted_at_ms"),
                            "retired": i.get("retired", False),
                            "completedResets": i["completed_resets"],
                        }
                        for i in [early1, early2, first, at, after, again]
                    ],
                },
            }
        elif packet["id"] == "A13":
            old = stack.identityService.current("worker1")
            peer = stack.identityService.current("worker2")
            put(stack, "public.txt", "published-checkpoint\n")
            # A peer DM channel existed before the old account retired.
            channel = stack.api(
                "POST",
                stack.mmurl + "/api/v4/channels/direct",
                [peer["mattermost_id"], old["mattermost_id"]],
                "Bearer " + peer["mattermost_token"],
            )
            replacement = stack.identityService.rotate("worker1", "retire-one")
            auth = {
                "gitea": "denied"
                if stack.status(
                    stack.giturl + "/api/v1/user", "token " + old["gitea_token"]
                )
                == 401
                else "accepted",
                "mattermost": "denied"
                if stack.status(
                    stack.mmurl + "/api/v4/users/me",
                    "Bearer " + old["mattermost_token"],
                )
                == 401
                else "accepted",
            }
            team = stack.api(
                "GET",
                stack.mmurl + "/api/v4/teams/name/team",
                auth="Bearer " + peer["mattermost_token"],
            )
            public = stack.api(
                "POST",
                stack.mmurl + "/api/v4/channels",
                {
                    "team_id": team["id"],
                    "name": "retired-target-probe",
                    "display_name": "Retired target probe",
                    "type": "O",
                },
                "Bearer " + peer["mattermost_token"],
            )
            targets = []
            raw_codes = []
            for destination, text in [
                (channel["id"], "a direct message"),
                (public["id"], "@" + old["username"] + " please answer"),
            ]:
                try:
                    stack.api(
                        "POST",
                        stack.mmurl + "/api/v4/posts",
                        {"channel_id": destination, "message": text},
                        "Bearer " + peer["mattermost_token"],
                    )
                    code = 200
                except urllib.error.HTTPError as e:
                    code = e.code
                raw_codes.append(code)
                targets.append("rejected" if code >= 400 else "accepted")
            agentdir = Path(packet["work"]) / "acp/worker1"
            agentdir.mkdir(parents=True)
            (agentdir / "current-turn.json").write_text(
                json.dumps({"turn_id": "new-turn", "username": replacement["username"]})
            )
            os.environ["BOARD_ACP_ROOT"] = str(agentdir.parent)
            # Invoke the original Board route with a stale turn and the actual persistent pool.
            import asyncio

            async def board_probe():
                await stack.db.routes()
                os.environ["BOARD_ACP_ROOT"] = str(agentdir.parent)
                notes = []
                await stack.db.note("FACT", "public-history-checkpoint", "worker2")
                for typ, content in [
                    ("PATCH_SUMMARY", "files=x | idea=old | evidence=passed"),
                    ("RETIRE", "old account retires"),
                ]:
                    notes.append(
                        (await stack.db.note(typ, content, "worker1", turn="old-turn"))[
                            "reason"
                        ]
                    )
                history = (await stack.db.history("public-history-checkpoint"))["total"]
                await stack.db.disconnect()
                return notes, history

            stale, hist = asyncio.run(board_probe())
            # The actual upstream TurnState archives and clears the departed session.
            sys.path.insert(0, str(ROOT / "core/agent"))
            session = module("agensh_worker_session", "core/agent/worker_session.py")
            home = Path(packet["work"]) / "worker-home"
            work = Path(packet["work"]) / "workspace"
            archive = Path(packet["work"]) / "archive"
            home.mkdir()
            work.mkdir()
            (home / ".gitconfig").write_text("[credential]\n helper = store\n")
            (home / ".git-credentials").write_text("")
            (work / "AGENTS.md").write_text("You are worker1.\n")
            state = session.TurnState(home, work, archive, os.getuid(), os.getgid())
            turn = state.begin()
            (home / "private-marker").write_text("departed-private-context")
            (home / ".copilot").mkdir()
            (home / ".copilot/session").write_text("old-session")
            state.finish(turn, "retire")
            state.configure_identity(replacement, stack.giturl)
            state.refresh_repository(stack.giturl, "team", "main")
            private = [
                str(p.relative_to(home))
                for p in home.rglob("*")
                if p.is_file()
                and (
                    "departed-private-context" in p.read_text(errors="ignore")
                    or "old-session" in p.read_text(errors="ignore")
                )
            ]
            published = (work / "main/public.txt").read_text()
            values = {
                "identities": [
                    {
                        "worker": old["worker"],
                        "generation": len(old["completed_resets"]) + 1,
                    },
                    {
                        "worker": replacement["worker"],
                        "generation": len(replacement["completed_resets"]) + 1,
                    },
                ],
                "oldAuth": auth,
                "oldTargets": targets,
                "staleWrites": stale,
                "publicHistory": {"boardCount": hist, "repositoryText": published},
                "privateContext": private,
            }
            manifest = json.loads((turn / "manifest.json").read_text())
            answer = {
                "events": [{"key": k, "value": v} for k, v in values.items()],
                "raw": {
                    "upstream": "b1b4a11e67d5dae759240b56c2babbbbf1344f73",
                    "calls": [
                        "Identities.rotate",
                        "retired-account plugin MessageWillBePosted",
                        "post_note",
                        "TurnState.finish",
                        "TurnState.configure_identity",
                        "TurnState.refresh_repository",
                    ],
                    "oldTargetHttpCodes": raw_codes,
                    "oldTargetChannelTypes": ["D", public["type"]],
                    "archiveStatus": manifest["status"],
                    "archiveSha256": manifest["sha256"],
                    "repositoryHead": process(
                        "git", "-C", work / "main", "rev-parse", "HEAD"
                    )
                    .stdout.decode()
                    .strip(),
                },
            }
        else:
            raise ValueError("Unknown identity fixture")
    finally:
        stack.close()
        proof.update(removed=stack.closed)
    return answer
