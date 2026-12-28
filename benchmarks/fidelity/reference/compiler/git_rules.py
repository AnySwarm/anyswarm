"""Public Git collaboration rules exercised with real repositories and processes."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path


class GitLab:
    def __init__(self, work, members):
        self.root = Path(work)
        self.root.mkdir(parents=True, exist_ok=True)
        self.remote = self.root / "team.git"
        self.raw = []
        self.members = members
        self.environment = {
            **os.environ,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z",
            "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z",
            "LC_ALL": "C",
        }
        self.command(
            self.root, "init", "--bare", "--initial-branch=main", str(self.remote)
        )
        self.seed = self.root / "seed"
        self.clone(self.seed, "initial")
        (self.seed / "current_tasks").mkdir()
        (self.seed / "current_tasks/.gitkeep").write_text("")
        (self.seed / "README.md").write_text("Shared team progress.\n")
        (self.seed / "shared.txt").write_text("base\n")
        self.commit(self.seed, "Create common workspace")
        self.command(self.seed, "push", "origin", "HEAD:main")
        self.base = self.command(self.seed, "rev-parse", "HEAD").stdout.strip()
        self.clones = {member: self.root / member for member in members}
        for actor, path in self.clones.items():
            self.clone(path, actor)

    def command(self, cwd, *args, check=True, environment=None):
        result = subprocess.run(
            ["git", "-c", "protocol.file.allow=always", *args],
            cwd=cwd,
            env={**self.environment, **(environment or {})},
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.raw.append(
            {
                "cwd": str(Path(cwd).relative_to(self.root)),
                "argv": list(args),
                "exit": result.returncode,
                "stdout": result.stdout,
                "stderr": result.stderr,
            }
        )
        if check and result.returncode:
            raise RuntimeError("Git failed: " + result.stderr)
        return result

    def clone(self, path, actor):
        self.command(self.root, "clone", str(self.remote), str(path))
        self.command(path, "config", "user.name", actor)
        self.command(path, "config", "user.email", actor + "@fidelity.invalid")

    def commit(self, cwd, message):
        self.command(cwd, "add", "-A")
        self.command(cwd, "commit", "-m", message)
        return self.command(cwd, "rev-parse", "HEAD").stdout.strip()

    def sync(self, actor):
        path = self.clones[actor]
        self.command(path, "fetch", "origin", "main")
        self.command(path, "reset", "--hard", "origin/main")

    def push(self, actor, **extra):
        return self.command(self.clones[actor], "push", "origin", "HEAD:main", **extra)

    def final(self):
        clone = self.root / "independent"
        self.clone(clone, "independent-reader")
        return clone

    def graph(self):
        return self.command(self.remote, "log", "--all", "--format=%H %P %an %s").stdout


def event(key, value):
    return {"key": key, "value": value}


def private(input, work):
    lab = GitLab(work, input["members"])
    owner = input["members"][0]
    name = input["privatePath"]
    (lab.clones[owner] / name).write_text(input["privateValue"])
    visibility = {a: (path / name).exists() for a, path in lab.clones.items()}
    tree = lab.command(
        lab.remote, "ls-tree", "-r", "--name-only", "main"
    ).stdout.splitlines()
    return [
        event(
            "workspaces",
            {
                "members": sorted(input["members"]),
                "distinct": len({p.resolve() for p in lab.clones.values()}),
                "remoteCount": len(
                    {
                        lab.command(p, "remote", "get-url", "origin").stdout.strip()
                        for p in lab.clones.values()
                    }
                ),
            },
        ),
        event("private", visibility),
        event("publishedPaths", tree),
    ], {"git": lab.raw, "graph": lab.graph(), "base": lab.base}


def race(input, work):
    lab = GitLab(work, input["members"])
    files = input["tasks"]
    for actor, path in lab.clones.items():
        (path / "current_tasks" / files[0]).write_text(actor + " claims parser\n")
        lab.commit(path, "Claim parser")
    arrivals = lab.remote / "arrivals"
    arrivals.mkdir()
    hook = lab.remote / "hooks/pre-receive"
    # A controlled service barrier proves each initial request reached receive-pack.
    hook.write_text(
        "#!"
        + shutil.which("python3")
        + "\nimport pathlib,sys,time,os\np=pathlib.Path("
        + repr(str(arrivals))
        + ')\nlines=sys.stdin.read()\nfirst="current_tasks"\n(p/str(os.getpid())).write_text(lines)\nend=time.monotonic()+10\nwhile len(list(p.iterdir()))<'
        + str(len(lab.members))
        + ":\n if time.monotonic()>end:sys.exit(77)\n time.sleep(.005)\n"
    )
    hook.chmod(0o700)
    barrier = threading.Barrier(len(input["members"]))
    results = {}

    def compete(actor):
        barrier.wait(10)
        results[actor] = lab.push(actor, check=False)

    threads = [
        threading.Thread(target=compete, args=(a,))
        for a in input.get("attemptOrder", input["members"])
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(18)
    if any(thread.is_alive() for thread in threads):
        raise RuntimeError("Git contention did not settle")
    arrival_count = len(list(arrivals.iterdir()))
    hook.unlink()
    winners = [a for a, r in results.items() if r.returncode == 0]
    if len(winners) != 1:
        raise RuntimeError("Expected one real non-forced push winner")
    losers = sorted(a for a in results if a not in winners)
    refused = sum("remote rejected" in results[a].stderr for a in losers)
    selections = []
    for actor in losers:
        lab.sync(actor)
        existing = {p.name for p in (lab.clones[actor] / "current_tasks").iterdir()}
        selected = next(t for t in files if t not in existing)
        (lab.clones[actor] / "current_tasks" / selected).write_text(
            actor + " chooses " + selected + "\n"
        )
        lab.commit(lab.clones[actor], "Select unclaimed work")
        lab.push(actor)
        selections.append(
            {
                "prior": "remote_rejected",
                "then": ["fetch", "read_locks", "new_lock_published"],
            }
        )
    final = lab.final()
    return [
        event(
            "competition",
            {
                "attempts": len(results),
                "receivePackArrivals": arrival_count,
                "accepted": len(winners),
                "remoteRejected": refused,
            },
        ),
        event("reselection", selections),
        event(
            "claims",
            sorted(
                p.name
                for p in (final / "current_tasks").iterdir()
                if p.name != ".gitkeep"
            ),
        ),
    ], {
        "git": lab.raw,
        "graph": lab.graph(),
        "winner": winners[0],
        "arrivals": {p.name: p.read_text() for p in arrivals.iterdir()},
    }


def filenames(input, work):
    lab = GitLab(work, input["members"])
    accepted = []
    for actor, row in zip(input["members"], input["locks"]):
        lab.sync(actor)
        p = lab.clones[actor] / "current_tasks" / row["path"]
        p.write_text(row["description"])
        lab.commit(lab.clones[actor], "Declare " + row["path"])
        result = lab.push(actor, check=False)
        accepted.append({"file": row["path"], "exit": result.returncode})
    final = lab.final()
    files = {
        p.name: p.read_text()
        for p in (final / "current_tasks").iterdir()
        if p.name != ".gitkeep"
    }
    return [event("accepted", accepted), event("locks", files)], {
        "git": lab.raw,
        "graph": lab.graph(),
    }


def integrate(input, work):
    lab = GitLab(work, input["members"])
    a, b, c = input["members"]
    for actor in (a, b, c):
        lab.sync(actor)
        (lab.clones[actor] / "current_tasks" / (actor + ".txt")).write_text(
            actor + " owns this work"
        )
        lab.commit(lab.clones[actor], "Claim " + actor)
        lab.push(actor)
    lab.sync(a)
    lab.sync(b)
    own = lab.clones[a]
    peer = lab.clones[b]
    same = input["conflict"]
    (own / ("shared.txt" if same else "a.txt")).write_text(input["firstValue"])
    (own / "current_tasks" / (a + ".txt")).unlink()
    ours = lab.commit(own, "Implement first change")
    (peer / ("shared.txt" if same else "b.txt")).write_text(input["secondValue"])
    (peer / "current_tasks" / (b + ".txt")).unlink()
    theirs = lab.commit(peer, "Implement second change")
    lab.push(b)
    lab.command(own, "fetch", "origin", "main")
    merged = lab.command(own, "merge", "--no-edit", "origin/main", check=False)
    conflicts = lab.command(
        own, "diff", "--name-only", "--diff-filter=U"
    ).stdout.splitlines()
    if merged.returncode:
        if conflicts != ["shared.txt"]:
            raise RuntimeError("Unexpected conflict")
        (own / "shared.txt").write_text(input["firstValue"] + input["secondValue"])
        lab.commit(own, "Resolve both changes explicitly")
    lab.push(a)
    final = lab.final()
    visible = {
        name: (final / name).read_text()
        for name in (["shared.txt"] if same else ["a.txt", "b.txt"])
    }
    parents = lab.command(final, "show", "-s", "--format=%P", "HEAD").stdout.split()
    ancestry = [
        lab.command(
            final, "merge-base", "--is-ancestor", commit, "HEAD", check=False
        ).returncode
        for commit in (ours, theirs)
    ]
    return [
        event(
            "merge",
            {
                "initialExit": merged.returncode,
                "conflicts": conflicts,
                "parents": len(parents),
                "contributionsRetained": ancestry,
            },
        ),
        event("files", visible),
        event(
            "remainingLocks",
            sorted(
                p.name
                for p in (final / "current_tasks").iterdir()
                if p.name != ".gitkeep"
            ),
        ),
    ], {"git": lab.raw, "graph": lab.graph(), "first": ours, "second": theirs}


def generation(input, work):
    lab = GitLab(work, input["members"])
    label = "fidelity-reference-" + str(os.getpid()) + "-" + str(time.time_ns())
    containers = []
    rounds = []
    image = subprocess.run(
        ["docker", "image", "inspect", "--format", "{{.Id}}", input["image"]],
        capture_output=True,
        text=True,
        timeout=15,
    )
    if image.returncode:
        return {
            "blocked": "Build the neutral pinned Git dependency image first.",
            "events": [],
            "raw": {"image": input["image"]},
        }
    try:
        for index in range(2):
            start = subprocess.run(
                [
                    "docker",
                    "run",
                    "-d",
                    "--init",
                    "--pull=never",
                    "--network=none",
                    "--cpus=1",
                    "--memory=512m",
                    "--pids-limit=128",
                    "--label",
                    "anyswarm.fidelity=" + label,
                    "--user",
                    str(os.getuid()) + ":" + str(os.getgid()),
                    "--tmpfs",
                    "/workspace:rw,uid="
                    + str(os.getuid())
                    + ",gid="
                    + str(os.getgid())
                    + ",mode=700",
                    "--mount",
                    "type=bind,src=" + str(lab.remote) + ",dst=/upstream",
                    "--entrypoint",
                    "sleep",
                    image.stdout.strip(),
                    "120",
                ],
                capture_output=True,
                text=True,
                timeout=25,
            )
            if start.returncode:
                return {
                    "blocked": "The pinned generation image is unavailable or cannot start.",
                    "events": [],
                    "raw": {"stderr": start.stderr, "image": input["image"]},
                }
            container = start.stdout.strip()
            containers.append(container)
            # Neither /workspace nor HOME is shared between generations.
            script = (
                "set -eu; export GIT_CONFIG_GLOBAL=/tmp/fidelity-gitconfig GIT_CONFIG_NOSYSTEM=1; git config --global --add safe.directory /upstream; git clone /upstream /workspace; cd /workspace; git config user.name generation-"
                + str(index + 1)
                + "; git config user.email generation@fidelity.invalid; "
                + "test -f README.md; if [ -f "
                + input["privatePath"]
                + " ]; then private=yes; else private=no; fi; "
                + 'echo "'
                + input["privateValue"]
                + '" > '
                + input["privatePath"]
                + "; "
                + 'echo "generation '
                + str(index + 1)
                + ' completed" >> README.md; git add README.md; git commit -m "Published generation '
                + str(index + 1)
                + '"; git push origin HEAD:main; '
                + 'printf "\\nOBSERVATION private=%s\\n" "$private"; cat README.md'
            )
            run = subprocess.run(
                ["docker", "exec", container, "sh", "-c", script],
                capture_output=True,
                text=True,
                timeout=35,
            )
            if run.returncode:
                raise RuntimeError(
                    "Generation process failed "
                    + str(run.returncode)
                    + ": "
                    + run.stderr
                    + " stdout="
                    + run.stdout
                )
            rounds.append(
                {
                    "generation": index + 1,
                    "freshWorkspace": "OBSERVATION private=no" in run.stdout,
                    "progress": run.stdout.split("OBSERVATION private=")[
                        -1
                    ].splitlines()[1:],
                }
            )
            lab.raw.append(
                {"container": container, "stdout": run.stdout, "stderr": run.stderr}
            )
            subprocess.run(
                ["docker", "rm", "--force", container],
                capture_output=True,
                check=True,
                timeout=20,
            )
        final = lab.final()
        return [
            event(
                "generations", {"containers": len(set(containers)), "rounds": rounds}
            ),
            event("publicProgress", (final / "README.md").read_text().splitlines()),
        ], {
            "git": lab.raw,
            "graph": lab.graph(),
            "image": image.stdout.strip(),
            "containers": containers,
        }
    finally:
        for container in containers:
            subprocess.run(
                ["docker", "rm", "--force", container], capture_output=True, timeout=20
            )
        result = subprocess.run(
            ["docker", "ps", "-aq", "--filter", "label=anyswarm.fidelity=" + label],
            capture_output=True,
            text=True,
            timeout=20,
        )
        if result.returncode or result.stdout.strip():
            raise RuntimeError("Generation resources were not removed")


def deliver(input, work):
    lab = GitLab(work, input["members"])
    for actor, row in zip(input["members"], input["modules"]):
        lab.sync(actor)
        path = lab.clones[actor]
        lock = path / "current_tasks" / (row["name"] + ".txt")
        lock.write_text(actor + " claims " + row["name"])
        lab.commit(path, "Claim " + row["name"])
        lab.push(actor)
        for name, content in row["files"].items():
            (path / name).write_text(content)
        lock.unlink()
        lab.commit(path, "Publish " + row["name"])
        lab.push(actor)
    final = lab.final()
    checker = lab.root / "checker.mjs"
    checker.write_text(input["checker"])
    baseline = subprocess.run(
        ["node", str(checker), str(final)], capture_output=True, text=True, timeout=12
    )
    if baseline.returncode:
        raise RuntimeError("Independent compiler check failed: " + baseline.stderr)
    observations = json.loads(baseline.stdout)
    selected = input["ablate"]
    source = (final / selected["path"]).read_text()
    if source.count(selected["before"]) != 1:
        raise RuntimeError("Ablation does not identify one contribution")
    (final / selected["path"]).write_text(
        source.replace(selected["before"], selected["after"])
    )
    changed = subprocess.run(
        ["node", str(checker), str(final)], capture_output=True, text=True, timeout=12
    )
    if changed.returncode:
        raise RuntimeError("Ablated compiler did not run to a result")
    altered = json.loads(changed.stdout)
    return [
        event("checks", observations),
        event("ablation", altered),
        event(
            "remainingLocks",
            sorted(
                p.name
                for p in (final / "current_tasks").iterdir()
                if p.name != ".gitkeep"
            ),
        ),
    ], {
        "git": lab.raw,
        "graph": lab.graph(),
        "baseline": baseline.stdout,
        "ablation": changed.stdout,
    }


def recovery(input, work):
    lab = GitLab(work, input["members"])
    holder, survivor, _ = input["members"]
    path = lab.clones[holder]
    (path / "current_tasks/held.txt").write_text(holder)
    lab.commit(path, "Claim held work")
    lab.push(holder)
    observed = lab.command(lab.remote, "rev-parse", "main").stdout.strip()
    revoked = lab.remote / "revoked"
    hook = lab.remote / "hooks/pre-receive"
    hook.write_text(
        "#!"
        + shutil.which("python3")
        + "\nimport sys,os,pathlib\nsys.stdin.read()\nif pathlib.Path("
        + repr(str(revoked))
        + ').exists() and os.environ.get("FIDE_ID")=='
        + repr(holder)
        + ':\n print("AUTH_REVOKED",file=sys.stderr);sys.exit(1)\n'
    )
    hook.chmod(0o700)
    writer = subprocess.Popen(["sleep", "120"])
    attempts = []
    try:
        attempts.append(
            {
                "when": "writer_running",
                "decision": "WRITER_RUNNING" if writer.poll() is None else "STOPPED",
            }
        )
        lab.sync(survivor)
        (lab.clones[survivor] / "survivor.txt").write_text(input["survivorValue"])
        lab.commit(lab.clones[survivor], "Survivor advances main")
        lab.push(survivor)
        writer.terminate()
        writer.wait(timeout=5)
        revoked.write_text(holder)
        (path / "late.txt").write_text("late effect")
        lab.commit(path, "Prepare late write")
        # Rebase onto current main so the request reaches the authorization hook.
        lab.command(path, "fetch", "origin", "main")
        lab.command(path, "rebase", "origin/main")
        late = lab.push(holder, check=False, environment={"FIDE_ID": holder})
        current = lab.command(lab.remote, "rev-parse", "main").stdout.strip()
        attempts.append(
            {
                "when": "changed_branch",
                "decision": "STALE_HEAD" if current != observed else "CURRENT",
            }
        )
        lab.sync(survivor)
        lock = lab.clones[survivor] / "current_tasks/held.txt"
        owner = lock.read_text()
        if owner != holder:
            raise RuntimeError("Lock ownership changed")
        lock.unlink()
        lab.commit(lab.clones[survivor], "Recover stopped owner lock")
        lab.push(survivor)
        final = lab.final()
        return [
            event("recovery", attempts),
            event(
                "lateWrite",
                {
                    "exit": late.returncode,
                    "remoteDenied": "remote rejected" in late.stderr
                    and "AUTH_REVOKED" in late.stderr,
                },
            ),
            event(
                "remaining",
                {
                    "locks": sorted(
                        p.name
                        for p in (final / "current_tasks").iterdir()
                        if p.name != ".gitkeep"
                    ),
                    "survivor": (final / "survivor.txt").read_text(),
                    "lateVisible": (final / "late.txt").exists(),
                    "writerStopped": writer.poll() is not None,
                },
            ),
        ], {
            "git": lab.raw,
            "graph": lab.graph(),
            "holderPid": writer.pid,
            "originalHead": observed,
            "observedNewHead": current,
        }
    finally:
        if writer.poll() is None:
            writer.terminate()
            writer.wait(timeout=5)


def execute(input, work):
    handlers = {
        "private": private,
        "race": race,
        "filenames": filenames,
        "integration": integrate,
        "generation": generation,
        "delivery": deliver,
        "recovery": recovery,
    }
    return handlers[input["scenario"]](input, work)
