"""Immutable source/task and least-privilege image checks; no inference calls."""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

REVISION = "0a195b7c72e176e56b66aad9544192f91da046db"


def source(root: Path):
    head = subprocess.check_output(
        ["git", "-C", str(root), "rev-parse", "HEAD"], text=True
    ).strip()
    if head != REVISION:
        raise ValueError("Legion upstream revision mismatch")
    if subprocess.check_output(["git", "-C", str(root), "status", "--porcelain"]):
        raise ValueError("Legion upstream must remain clean")
    return {"revision": head}


def task(root: Path):
    locked = json.loads((Path(__file__).parent / "task-identity.json").read_text())
    comparison = json.loads((root / "comparison.json").read_text())
    if comparison.get("reference") != locked["reference"]:
        raise ValueError("Wrong task dataset revision")
    if comparison.get("task") != locked["task"]:
        raise ValueError("Wrong task identity")
    actual = {}
    for name, digest in locked["files"].items():
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise ValueError("Missing or linked task input " + name)
        actual[name] = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual[name] != digest:
            raise ValueError("Task bytes differ: " + name)
    branches = {
        Path(name).stem.removesuffix(".tar")
        for name in actual
        if name.endswith(".tar.gz")
    }
    checks = comparison.get("checks", [])
    if (
        len(branches) != 11
        or len(checks) != 11
        or {row["branch"] for row in checks} != branches
    ):
        raise ValueError(
            "All eleven original test archives must be independently compared"
        )
    for row in checks:
        digest = actual["tests/blobs/tests/" + row["branch"] + ".tar.gz"]
        if not row.get("same") or row.get("local") != digest or row.get("hf") != digest:
            raise ValueError("Original/HF archive comparison failed")
    return {
        "datasetRevision": locked["reference"],
        "identity": locked["task"],
        "files": actual,
        "originalArchiveCount": len(branches),
        "comparisonSha256": hashlib.sha256(
            (root / "comparison.json").read_bytes()
        ).hexdigest(),
        "cleanroomImage": locked["cleanroomImage"],
    }


def image(tag: str):
    subprocess.run(["docker", "compose", "version"], check=True, capture_output=True)
    inspect = json.loads(subprocess.check_output(["docker", "image", "inspect", tag]))[
        0
    ]
    check = r"""set -eu
uid=$(id -u)
test "$uid" -ne 0
test -w /workspace
test ! -r /workspace/executable
test -x /workspace/executable
test ! -r /opt/programbench/executable
test -x /opt/programbench/executable
test "$(stat -c '%u:%g:%a' /opt/programbench/executable)" = 0:0:111
test -r /workspace/README.md
test -r /workspace/LICENSE-APACHE
test -r /workspace/LICENSE-MIT
test -d /workspace/doc
test "$(pi --version)" = 1.5.0
printf 'uid=%s\n' "$uid"
/opt/programbench/executable --version
python3 --version
git --version
"""
    probe = subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,size=32m",
            inspect["Id"],
            "sh",
            "-c",
            check,
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if probe.returncode:
        raise RuntimeError(
            "Task image least-privilege preflight failed: " + probe.stderr
        )
    return {
        "id": inspect["Id"],
        "tag": tag,
        "configuredUser": inspect["Config"].get("User"),
        "inspection": probe.stdout,
        "workingDirectory": inspect["Config"].get("WorkingDir"),
    }
