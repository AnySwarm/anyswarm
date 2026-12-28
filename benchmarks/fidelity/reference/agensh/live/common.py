"""Private deployment helpers; all application behavior remains in pinned upstream modules."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

REVISION = "b1b4a11e67d5dae759240b56c2babbbbf1344f73"
TASK = "jgm__pandoc.5caad90"
TASK_IMAGE = "programbench/jgm_1776_pandoc.5caad90@sha256:02add2de637e9b5f42ecb3600944a15f7a6311107a872f2a95b31eb97c279681"
IMAGES = {
    "agent": "anyswarm-fidelity-agensh-pandoc-codex:b1b4a11-0180",
    "router": "anyswarm-fidelity-agensh-router:b1b4a11",
    "board": "anyswarm-fidelity-agensh-board:b1b4a11",
    "bootstrap": "anyswarm-fidelity-agensh-bootstrap:b1b4a11",
    "secret": "anyswarm-fidelity-agensh-secret:b1b4a11",
    "export": "anyswarm-fidelity-agensh-native:python313",
}


def call(*args, cwd=None, env=None, input=None, timeout=1200, log=None, check=True):
    r = subprocess.run(
        [str(a) for a in args],
        cwd=cwd,
        env=env,
        input=input,
        capture_output=True,
        timeout=timeout,
    )
    if log:
        Path(log).write_bytes(r.stdout + r.stderr)
        Path(log).chmod(0o600)
    if check and r.returncode:
        raise RuntimeError(
            f"{args[0]} {args[1]} exited {r.returncode}; see private log"
        )
    return r


def write_json(path, value, private=False):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n")
    temporary.chmod(0o600 if private else 0o644)
    temporary.replace(path)


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    sys.modules[name] = m
    spec.loader.exec_module(m)
    return m


def digest(path):
    return hashlib.file_digest(Path(path).open("rb"), "sha256").hexdigest()


def source(work):
    root = Path(work) / "upstream"
    sys.path[:0] = [str(root), str(root / "core/agent"), str(root / "core/common")]
    return root


def prepare(work, upstream, build=False):
    work = Path(work).resolve()
    work.mkdir(parents=True, exist_ok=True)
    upstream = Path(upstream).resolve()
    if (
        call("git", "-C", upstream, "rev-parse", "HEAD").stdout.decode().strip()
        != REVISION
    ):
        raise ValueError("Wrong upstream commit")
    if call("git", "-C", upstream, "status", "--porcelain").stdout:
        raise ValueError("Upstream checkout is dirty")
    if not (work / "upstream").exists():
        shutil.copytree(
            upstream,
            work / "upstream",
            ignore=shutil.ignore_patterns(".git", "__pycache__"),
        )
    root = source(work)
    # The exported deployment tree must retain every tracked upstream byte.
    tracked = call("git", "-C", upstream, "ls-files", "-z").stdout.decode().split("\0")
    source_hashes = {}
    for name in filter(None, tracked):
        original, deployed = upstream / name, root / name
        if original.is_file():
            expected = digest(original)
            if not deployed.is_file() or digest(deployed) != expected:
                raise ValueError(
                    "Deployment source differs from pinned upstream: " + name
                )
            source_hashes[name] = expected
    if build:
        jobs = [
            (
                "base",
                root / "core/agent/Dockerfile.base",
                root,
                "anyswarm-fidelity-agensh-base:b1b4a11",
            ),
            (
                "router",
                root / "core/mini-router/Dockerfile",
                root / "core/mini-router",
                IMAGES["router"],
            ),
            (
                "board",
                root / "core/board-service/Dockerfile",
                root / "core/board-service",
                IMAGES["board"],
            ),
            (
                "bootstrap",
                root / "core/docker/bootstrap/Dockerfile",
                root / "core/docker/bootstrap",
                IMAGES["bootstrap"],
            ),
            (
                "secret",
                root / "core/secret-service/Dockerfile",
                root / "core",
                IMAGES["secret"],
            ),
        ]
        for name, dockerfile, context, tag in jobs:
            call(
                "docker",
                "build",
                "--pull=false",
                "-t",
                tag,
                "-f",
                dockerfile,
                context,
                log=work / (name + "-build.log"),
            )
        call(
            "docker",
            "build",
            "--pull=false",
            "-t",
            IMAGES["export"],
            "-f",
            Path(__file__).with_name("Dockerfile.export"),
            Path(__file__).parent,
            log=work / "export-helper-build.log",
        )
        call(
            "docker",
            "build",
            "--pull=false",
            "--target",
            "codex",
            "--build-arg",
            "TASK_IMAGE=" + TASK_IMAGE,
            "--build-arg",
            "AGENT_BASE_IMAGE=anyswarm-fidelity-agensh-base:b1b4a11",
            "--build-arg",
            "AGENT_HARNESS=codex",
            "--build-arg",
            "CODEX_CLI_VERSION=0.180.0",
            "-t",
            IMAGES["agent"],
            "-f",
            root / "core/agent/Dockerfile",
            root,
            log=work / "worker-build.log",
            timeout=3600,
        )
    image_ids = {
        k: json.loads(call("docker", "image", "inspect", v).stdout)[0]["Id"]
        for k, v in {**IMAGES, "task": TASK_IMAGE}.items()
    }
    codex_version = (
        call(
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "--entrypoint",
            "/usr/local/bin/codex-wrapped",
            IMAGES["agent"],
            "--version",
        )
        .stdout.decode()
        .strip()
    )
    if codex_version != "codex-cli 0.180.0":
        raise ValueError("Unexpected native client version: " + codex_version)
    if not (work / "assets/executable").exists():
        call(
            sys.executable,
            root / "tasks/programbench/scripts/pbench_submission.py",
            "seed",
            "--image",
            TASK_IMAGE,
            "--into",
            work / "seed",
            "--bin-out",
            work / "assets/executable",
            log=work / "seed.log",
        )
        for p in (work / "seed").iterdir():
            if p.is_file():
                shutil.copy2(p, work / "assets" / p.name)
        call(
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "-v",
            str(work / "assets") + ":/assets",
            "python:3.13-slim",
            "python3",
            "-c",
            'import os;os.chown("/assets/executable",0,0);os.chmod("/assets/executable",0o111)',
        )
    from tasks.programbench.skill_pack import config

    config.export_prompts(work / "prompt-export")
    prompt_hashes = {
        str(p.relative_to(work / "prompt-export")): digest(p)
        for p in (work / "prompt-export").rglob("*")
        if p.is_file()
    }
    manifest = {
        "upstream": REVISION,
        "nativeClient": codex_version,
        "task": TASK,
        "sourceFiles": source_hashes,
        "taskImage": TASK_IMAGE,
        "images": image_ids,
        "promptHashes": prompt_hashes,
        "seedFiles": {
            p.name: digest(p) for p in (work / "seed").iterdir() if p.is_file()
        },
        "variant": "original Agensh ProgramBench with Codex0.180.0 gpt-6.1-sol medium; private bounded deployment",
    }
    write_json(work / "prepared.json", manifest)
    return manifest
