"""Original Legion shared-repository Resource and portable tools over real Git HTTP."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile

from legion.harbor.builtin.resources import gateway, local_repo
from legion.harbor.tools.bundle import build_tool_bundle

GIT_ENV = {
    "GIT_AUTHOR_NAME": "reference-member",
    "GIT_AUTHOR_EMAIL": "reference@invalid.local",
    "GIT_COMMITTER_NAME": "reference-member",
    "GIT_COMMITTER_EMAIL": "reference@invalid.local",
    "GIT_AUTHOR_DATE": "2000-01-01T00:00:00+00:00",
    "GIT_COMMITTER_DATE": "2000-01-01T00:00:00+00:00",
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
}


class Workspace:
    def __init__(self, work):
        self.work = work
        self.repo = local_repo.Resource(
            {"workspace": "/workspace"},
            state_dir=work / "repo-state",
            agents=[],
            secrets=[],
        )
        self.gateway = gateway.Resource(
            {"port": 0}, state_dir=work / "gateway-state", agents=[], secrets=[]
        )
        self.names = [f"agent-{i:03d}" for i in range(1, 5)]
        self.folder = {name: work / name / "workspace" for name in self.names}
        self.envs = {}
        self.calls = []
        self.clones = []

    async def start(self, starters=None):
        await self.repo.start()
        self.gateway.git = self.repo
        await self.gateway.start()
        self.url = self.gateway.url + "/git/repo.git"
        tools = Path(local_repo.__file__).parents[1] / "tools"
        archive = build_tool_bundle(
            tools, ["local_workspace.*"], self.work / "workspace-tools.tar.gz"
        )
        self.portable = self.work / "portable"
        self.portable.mkdir()
        with tarfile.open(archive.archive) as bundle:
            bundle.extractall(self.portable, filter="data")
        self.manifest = archive.manifest
        for name, folder in self.folder.items():
            folder.mkdir(parents=True)
            for file, data in (starters or {}).items():
                path = folder / file
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(data)
            token = self.gateway.bind(name)["env"]["LEGION_LOCAL_REPO_TOKEN"]
            self.envs[name] = {
                **os.environ,
                **GIT_ENV,
                **self.repo.bind(name)["env"],
                "LEGION_LOCAL_REPO_WORKSPACE": str(folder),
                "LEGION_LOCAL_REPO_GIT_DIR": str(self.work / name / "team-git"),
                "LEGION_LOCAL_REPO_URL": self.url,
                "LEGION_LOCAL_REPO_TOKEN": token,
                "LEGION_TOOLS_MANIFEST": str(self.portable / "manifest.json"),
            }
        return self

    async def tool(self, actor, op, **arguments):
        result = await asyncio.to_thread(
            subprocess.run,
            [
                sys.executable,
                "-S",
                str(self.portable / "bin/legion-tool"),
                "local_workspace." + op,
                "--json",
                json.dumps(arguments),
            ],
            env=self.envs[actor],
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.calls.append(
            {
                "actor": actor,
                "op": op,
                "arguments": arguments,
                "exit": result.returncode,
                "stdout": result.stdout,
                "stderr": result.stderr,
            }
        )
        if result.returncode:
            raise RuntimeError(
                "upstream tool failed " + op + ": " + result.stdout + result.stderr
            )
        return json.loads(result.stdout)

    def git(self, actor, *args, check=True):
        env = self.envs[actor]
        command = [
            "git",
            "--git-dir=" + env["LEGION_LOCAL_REPO_GIT_DIR"],
            "--work-tree=" + str(self.folder[actor]),
            *args,
        ]
        proc = subprocess.run(
            command, env=env, capture_output=True, text=True, timeout=45
        )
        if check and proc.returncode:
            raise RuntimeError(proc.stderr)
        return proc

    def remote_files(self):
        output = local_repo.git(
            self.repo.repository,
            "ls-tree",
            "-r",
            "--name-only",
            "refs/heads/main",
            text=True,
        ).stdout
        return output.splitlines()

    def remote_text(self, path):
        return local_repo.git(
            self.repo.repository, "show", "refs/heads/main:" + path, text=True
        ).stdout

    def write(self, actor, path, text, executable=False):
        file = self.folder[actor] / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        if executable:
            file.chmod(0o755)

    async def clone(self, name):
        dest = self.work / name
        proc = await asyncio.to_thread(
            subprocess.run,
            [
                "git",
                "-c",
                "http.extraHeader=X-World-Token: "
                + self.envs[self.names[0]]["LEGION_LOCAL_REPO_TOKEN"],
                "clone",
                "--quiet",
                self.url,
                str(dest),
            ],
            env={**os.environ, **GIT_ENV},
            capture_output=True,
            text=True,
            timeout=45,
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr)
        self.clones.append(dest)
        return dest

    async def close(self):
        url = self.gateway.url
        await self.gateway.stop()
        await self.repo.stop()
        import httpx

        try:
            async with httpx.AsyncClient(timeout=0.3) as client:
                await client.get(url + "/git/repo.git/info/refs")
        except httpx.TransportError:
            return {
                "gatewayStopped": True,
                "repositoryPreserved": self.repo.repository.is_dir(),
            }
        raise RuntimeError("Gateway still reachable after stop")

    def raw(self):
        pushes = self.repo.state_dir / "pushes.jsonl"
        return {
            "source": "original resources.local_repo, resources.gateway and bundled local_workspace tools",
            "calls": self.calls,
            "pushLog": [json.loads(line) for line in pushes.read_text().splitlines()]
            if pushes.exists()
            else [],
            "manifest": self.manifest,
        }


async def initial(work, inputs):
    ws = await Workspace(work).start(inputs["starters"])
    try:
        attached = {name: await ws.tool(name, "attach") for name in ws.names}
        before = ws.remote_files()
        untracked = {
            name: (await ws.tool(name, "diff"))["untracked"] for name in ws.names
        }
        facts = {
            "members": len(ws.names),
            "sameHead": len({row["head"] for row in attached.values()}) == 1,
            "mainFiles": before,
            "startersUntracked": {name: sorted(untracked[name]) for name in ws.names},
            "distinctWorkspaces": len({str(p.resolve()) for p in ws.folder.values()}),
            "privateAcrossPeers": [],
        }
        for name in ws.names:
            ws.write(name, "private-" + name + ".txt", name + "-" + inputs["nonce"])
        for name in ws.names:
            facts["privateAcrossPeers"].append(
                {
                    "actor": name,
                    "visiblePrivate": sorted(
                        p.name for p in ws.folder[name].glob("private-*")
                    ),
                }
            )
        payload = {
            "events": [{"key": "initialWorkspaces", "value": facts}],
            "raw": {**ws.raw(), "attachment": attached},
        }
        return payload
    finally:
        cleanup = await ws.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup


async def selective(work, inputs):
    ws = await Workspace(work).start(inputs["starters"])
    try:
        a, b = ws.names[:2]
        for actor in ws.names:
            await ws.tool(actor, "attach")
        empty = ws.remote_files()
        for file, data in inputs["changes"].items():
            ws.write(a, file, data)
        committed = await ws.tool(
            a, "commit", files=[inputs["selected"]], message="Select one file"
        )
        diff = await ws.tool(a, "diff")
        before = ws.remote_files()
        published = await ws.tool(a, "publish")
        remote = ws.remote_files()
        await ws.tool(b, "sync")
        seen = sorted(p.name for p in ws.folder[b].iterdir() if p.is_file())
        # Leave a's unrelated untracked source intact, as original publish does.
        head = local_repo.refs(ws.repo.repository)["refs/heads/main"]
        noop = await ws.tool(a, "publish")
        facts = {
            "initialMain": empty,
            "beforePublish": before,
            "publishedFiles": remote,
            "peerFiles": seen,
            "uncommittedStillPrivate": sorted(diff["untracked"]),
            "publish": {"ok": published["ok"], "commits": published["commits_pushed"]},
            "repeat": {k: noop[k] for k in ["ok", "stage", "commits_pushed", "synced"]},
            "repeatKeptHead": head
            == local_repo.refs(ws.repo.repository)["refs/heads/main"],
        }
        payload = {
            "events": [{"key": "selectivePublish", "value": facts}],
            "raw": {**ws.raw(), "selectedCommit": committed},
        }
        return payload
    finally:
        cleanup = await ws.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup


async def merging(work, inputs):
    ws = await Workspace(work).start()
    try:
        a, b = inputs["actors"]
        for actor in ws.names:
            await ws.tool(actor, "attach")
        for file, text in inputs["initial"].items():
            ws.write(a, file, text)
        await ws.tool(
            a, "commit", files=list(inputs["initial"]), message=inputs["initialMessage"]
        )
        await ws.tool(a, "publish")
        await ws.tool(b, "sync")
        for patch in inputs["separate"]:
            ws.write(patch["actor"], patch["path"], patch["text"])
            await ws.tool(
                patch["actor"],
                "commit",
                files=[patch["path"]],
                message=patch["message"],
            )
        pa = await ws.tool(a, "publish")
        pb = await ws.tool(b, "publish")
        await ws.tool(a, "sync")
        independent = {f: ws.remote_text(f) for f in ["a.txt", "b.txt"]}
        for patch in inputs["conflict"]:
            ws.write(patch["actor"], patch["path"], patch["text"])
            await ws.tool(
                patch["actor"],
                "commit",
                files=[patch["path"]],
                message=patch["message"],
            )
        await ws.tool(a, "publish")
        conflict = await ws.tool(b, "publish")
        marked = (ws.folder[b] / "shared.txt").read_text()
        patch = inputs["resolution"]
        ws.write(patch["actor"], patch["path"], patch["text"])
        await ws.tool(
            patch["actor"], "commit", files=[patch["path"]], message=patch["message"]
        )
        solved = await ws.tool(b, "publish")
        observer = await ws.clone("independent-observer")
        facts = {
            "independentFiles": independent,
            "independentAccepted": [pa["ok"], pb["ok"]],
            "conflict": {
                "ok": conflict["ok"],
                "stage": conflict["stage"],
                "files": conflict.get("files", []),
            },
            "actualConflictMarkers": "<<<<<<<" in marked
            and "A side" in marked
            and "B side" in marked,
            "resolutionAccepted": solved["ok"],
            "final": {
                file: (observer / file).read_text()
                for file in ["a.txt", "b.txt", "shared.txt"]
            },
            "mergeCommits": int(
                ws.git(b, "rev-list", "--count", "--min-parents=2", "HEAD").stdout
            ),
            "lockFiles": list(observer.glob("current_tasks/*")),
        }
        facts["lockFiles"] = [p.name for p in facts["lockFiles"]]
        payload = {
            "events": [{"key": "integration", "value": facts}],
            "raw": {
                **ws.raw(),
                "graph": ws.git(b, "log", "--format=%H %P %s", "HEAD").stdout,
            },
        }
        return payload
    finally:
        cleanup = await ws.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = cleanup


async def tool_surface(work, inputs):
    from board_driver import BoardDriver

    ws = await Workspace(work).start(inputs["starters"])
    board = await BoardDriver(work / "board").start()
    try:
        a = inputs["actor"]
        contract = []

        async def call(op, **args):
            result = await ws.tool(a, op, **args)
            contract.append(
                {
                    "tool": "local_workspace." + op,
                    "input": args,
                    "fields": sorted(result),
                    "outcome": result.get("stage", "accepted"),
                }
            )
            return result

        await call("status")
        await call("diff")
        ws.write(a, inputs["file"], inputs["text"])
        await call("commit", files=[inputs["file"]], message=inputs["commitMessage"])
        await call("sync")
        await call("publish")
        await call("publish")
        for op, args in [
            ("post", {"text": inputs["boardText"]}),
            ("read", {"unread": True}),
            ("wait", {"timeout": 0, "unread": True}),
        ]:
            result = board.call(a, op, **args)
            contract.append(
                {
                    "tool": "message_board." + op,
                    "input": args,
                    "fields": sorted(result),
                    "outcome": "accepted" if "error" not in result else "rejected",
                }
            )
        # Exercise actual failing tool path; retain original raw result and exit.
        try:
            await ws.tool(
                a,
                "commit",
                files=[inputs["missingFile"]],
                message=inputs["invalidMessage"],
            )
            missing = "accepted"
        except RuntimeError:
            missing = "rejected"
        invalid = board.call(a, "post", text=inputs["invalidPost"])
        payload = {
            "events": [
                {"key": "toolSurface", "value": contract},
                {
                    "key": "failedTools",
                    "value": {
                        "missingCommit": missing,
                        "emptyPost": "rejected" if "error" in invalid else "accepted",
                    },
                },
            ],
            "raw": {
                **ws.raw(),
                "board": board.calls,
                "source": "Original portable local_workspace tool manifest/runner and original message_board operations",
            },
        }
        return payload
    finally:
        a = await ws.close()
        b = await board.close()
        if "payload" in locals():
            payload["raw"]["cleanup"] = {"git": a, "board": b}


async def dirty_sync(work, inputs):
    ws = await Workspace(work).start()
    try:
        a,b=inputs['actors']
        await ws.tool(a,'status')
        await ws.tool(b,'status')
        ws.write(a,'edit.txt','base\n')
        await ws.tool(a,'commit',files=['edit.txt'],message='base')
        await ws.tool(a,'publish')
        await ws.tool(b,'sync')
        ws.write(b,'edit.txt','private edit\n')
        def snapshot():
            return dict(head=ws.git(b,'rev-parse','HEAD').stdout.strip(),index=ws.git(b,'write-tree').stdout.strip(),text=(ws.folder[b]/'edit.txt').read_text(),remote=ws.git(b,'rev-parse','team/main').stdout.strip())
        outputs=[]
        for update in [False,True]:
            if update:
                ws.write(a,'other.txt','new remote\n')
                await ws.tool(a,'commit',files=['other.txt'],message='remote')
                await ws.tool(a,'publish')
            before=snapshot()
            reply=await ws.tool(b,'sync')
            after=snapshot()
            outputs.append(dict(remoteUpdated=update,refusal={k:reply[k] for k in ['ok','stage','files']},unchanged=before==after))
        await ws.tool(b,'commit',files=['edit.txt'],message='private now committed')
        synced=await ws.tool(b,'sync')
        payload=dict(events=[dict(key='dirtySync',value=dict(attempts=outputs,cleanSync=synced['ok'],keptPrivate=(ws.folder[b]/'edit.txt').read_text()=='private edit\n',receivedRemote=(ws.folder[b]/'other.txt').read_text()=='new remote\n'))],raw={**ws.raw(),"source":"original portable local_workspace.sync over real Git HTTP; head, index, worktree and remote ref checked before/after refusals"})
        return payload
    finally:
        cleanup=await ws.close()
        if 'payload' in locals():payload['raw']['cleanup']=cleanup
