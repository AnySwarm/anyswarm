"""Use the upstream export function on a genuine service repository at a controlled cutoff."""

from __future__ import annotations
import base64, json, os, tarfile
from pathlib import Path
from fixture import ROOT, LEDGER, process
from services import Services
from identity import put, git_environment


def run(packet):
    stack = Services(Path(packet["work"]) / "services")
    proof = {
        "service": "original export with real Gitea/Mattermost",
        "requested": True,
        "removed": False,
    }
    LEDGER.append(proof)
    answer = None
    try:
        stack.start()
        user = {"username": "chairman", "gitea_token": stack.git_token}
        put(
            stack,
            "compile.sh",
            "#!/bin/sh\nset -eu\nprintf '#!/bin/sh\\nprintf deadline\\\\n\\n' > executable\nchmod +x executable\n",
        )
        current = put(stack, "version.txt", "deadline\n")
        sha = current["content"]["sha"]
        deadlineText = base64.b64decode(
            stack.api(
                "GET",
                stack.giturl + "/api/v1/repos/team/main/contents/version.txt",
                auth="token " + stack.git_token,
            )["content"]
        ).decode()
        deadlineFiles = [
            f["name"]
            for f in stack.api(
                "GET",
                stack.giturl + "/api/v1/repos/team/main/contents",
                auth="token " + stack.git_token,
            )
        ]
        firstHead = stack.api(
            "GET",
            stack.giturl + "/api/v1/repos/team/main/branches/main",
            auth="token " + stack.git_token,
        )["commit"]["id"]
        stack.api(
            "POST",
            stack.giturl + "/api/v1/repos/team/main/branches",
            {"new_branch_name": "unfinished", "old_branch_name": "main"},
            "token " + stack.git_token,
        )
        put(stack, "unmerged.txt", "not-a-delivery\n", branch="unfinished")
        command = [
            "python3",
            str(ROOT / "tasks/programbench/scripts/pbench_submission.py"),
            "export",
            "--from-gitea",
            stack.giturl + "/team/main.git",
            "--task",
            "jgm__pandoc.5caad90",
            "--out-dir",
            str(Path(packet["work"]) / "export"),
        ]
        output = process(*command, env=git_environment(stack, user))
        archive = Path(packet["work"]) / "export/jgm__pandoc.5caad90/submission.tar.gz"
        with tarfile.open(archive) as bundle:
            frozen = {
                f.name: bundle.extractfile(f).read().decode()
                for f in bundle
                if f.isfile()
            }
            exportCommit = bundle.pax_headers.get("comment")
        put(stack, "version.txt", "late\n", sha=sha)
        latest = stack.api(
            "GET",
            stack.giturl + "/api/v1/repos/team/main/contents/version.txt",
            auth="token " + stack.git_token,
        )
        lateText = base64.b64decode(latest["content"]).decode()
        lateFiles = [
            f["name"]
            for f in stack.api(
                "GET",
                stack.giturl + "/api/v1/repos/team/main/contents",
                auth="token " + stack.git_token,
            )
        ]
        lateHead = stack.api(
            "GET",
            stack.giturl + "/api/v1/repos/team/main/branches/main",
            auth="token " + stack.git_token,
        )["commit"]["id"]
        answer = {
            "events": [
                {
                    "key": "deadlineTree",
                    "value": {
                        "version": deadlineText,
                        "unmerged": "unmerged.txt" in deadlineFiles,
                    },
                },
                {
                    "key": "lateTree",
                    "value": {
                        "version": lateText,
                        "unmerged": "unmerged.txt" in lateFiles,
                    },
                },
                {
                    "key": "exportTree",
                    "value": {
                        "version": frozen["version.txt"],
                        "unmerged": "unmerged.txt" in frozen,
                    },
                },
                {"key": "released", "value": False},
            ],
            "raw": {
                "upstream": "b1b4a11e67d5dae759240b56c2babbbbf1344f73",
                "calls": [
                    "pbench_submission.py export",
                    "export_from_gitea",
                    "export_from_dir",
                ],
                "cutoffMs": packet["input"]["deadline"],
                "deadlineHead": firstHead,
                "lateHead": lateHead,
                "exportCommit": exportCommit,
                "exportLog": output.stdout.decode(),
                "archiveFiles": sorted(frozen),
                "exportPrecedesLateWrite": firstHead != lateHead
                and frozen["version.txt"] != lateText,
            },
        }
    finally:
        stack.close()
        proof["removed"] = stack.closed
        if answer:
            answer["events"][-1]["value"] = stack.closed
    return answer
