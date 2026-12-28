"""Docker boundary for the pinned ProgramBench compiler and test branches."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

from catalog import TASKS

WORKERS = "PYTEST_XDIST_AUTO_NUM_WORKERS="
BASE_OPTIONS = "PYTEST_ADDOPTS=--max-worker-restart=4"
# Bare pytest runs from /workspace. Explicit upstream test paths retain precedence.
BRANCH_OPTIONS = BASE_OPTIONS + " -c /dev/null --rootdir=. --confcutdir=/workspace/eval -o testpaths=eval/tests"


def container_commands(task: str, label: str, args: list[str]) -> tuple[list[str], list[str], int | None]:
    """Return the pinned upstream request, permitted launch and branch worker count."""
    if len(args) < 4 or not all(isinstance(arg, str) for arg in args) or "--name" not in args[:-1]:
        raise ValueError("Incomplete evaluator launch")
    image = args[-3]
    name = args[args.index("--name") + 1]
    serial = WORKERS + "1" in args
    upstream = ["run", "-d", "--init", "--name", name, "-w", "/workspace", "--cpus", "2",
                "-e", WORKERS + ("1" if serial else "2"), "-e", BASE_OPTIONS, "--init", image, "sleep", "2h"]
    limits = ["--pull=never", "--network=none", "--memory=4g", "--pids-limit=512",
              "--security-opt=no-new-privileges", "--label", "anyswarm.evaluation=" + label]
    deployed = upstream[1:]
    workers = None
    if image.startswith("programbench-compiled/" + TASKS[task]["instance"] + ":"):
        # Keep eval/results.xml on disk for upstream docker cp.
        limits.extend(["--tmpfs", "/workspace/eval/tests:rw,nosuid,nodev"])
        deployed[deployed.index(BASE_OPTIONS)] = BRANCH_OPTIONS
        # Overlap Pandoc's retry sleeps inside the same two CPUs. Preserve serial crash recovery.
        workers = 1 if serial else (4 if task == "pandoc" else 2)
        if not serial:
            deployed[deployed.index(WORKERS + "2")] = WORKERS + str(workers)
    elif not image.startswith("anyswarm-evaluation-cleanroom:") or serial:
        raise ValueError("Unexpected evaluator image or compiler settings")
    return upstream, ["run", *limits, *deployed], workers


def branch_workers(task: str, label: str, operations: list[list[str]], *, required: int = 0) -> list[int]:
    """Check the effective launches independently of the evaluator's score."""
    workers = []
    names = set()
    for args in operations:
        if args[:1] != ["run"]:
            continue
        _, permitted, count = container_commands(task, label, args)
        name = permitted[permitted.index("--name") + 1]
        if args != permitted or name in names:
            raise ValueError("Evaluator launch policy mismatch")
        names.add(name)
        if count is not None:
            workers.append(count)
    if sum(count > 1 for count in workers) < required:
        raise ValueError("Incomplete branch deployment evidence")
    return workers


def launch(task: str, label: str) -> None:
    args = sys.argv[1:]
    if args[:1] == ["run"]:
        upstream, deployed, _ = container_commands(task, label, args)
        if args != upstream:
            raise ValueError("Unexpected upstream launch settings")
        args = deployed
    journal = Path(sys.argv[0]).with_name("owned-docker.jsonl")
    with journal.open("a") as stream:
        stream.write(json.dumps(args) + "\n")
    os.execvp("docker", ["docker", *args])


def create_wrapper(output: Path, task: str, label: str) -> Path:
    path = output / "docker-private.py"
    (output / "owned-docker.jsonl").touch(mode=0o600, exist_ok=False)
    path.write_text(f"""#!{sys.executable} -I
import sys
sys.dont_write_bytecode = True
sys.path.insert(0, {str(Path(__file__).resolve().parent)!r})
from deployment import launch
launch({task!r}, {label!r})
""")
    path.chmod(0o700)
    return path
