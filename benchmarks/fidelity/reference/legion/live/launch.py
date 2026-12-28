#!/usr/bin/env python3
"""Original Legion four-member Pastel launcher. Run calls only the explicitly scoped route."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import time
import traceback
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[5]
UP = Path(
    os.environ.get("LEGION_REF", ROOT / "experiments/fidelity/upstream/legion")
).resolve()
PYTHON = Path(
    os.environ.get("LEGION_PYTHON", ROOT / "experiments/fidelity/l-env/bin/python")
).absolute()
if (
    __name__ == "__main__"
    and Path(sys.prefix).resolve() != PYTHON.parent.parent.resolve()
    and PYTHON.is_file()
):
    os.execv(str(PYTHON), [str(PYTHON), "-B", __file__, *sys.argv[1:]])
sys.path.insert(0, str(UP / "src"))

import httpx
from legion.controller.api import create_app
from legion.controller.local import LocalJobsClient
from legion.controller.localrun import _Server
from legion.controller.reconcile import Settings, reconcile
from legion.controller.store import Store
from legion.harbor.spec import Spec, compile_spec
from legion.harbor.tools.bundle import build_tool_bundle
from preflight import image as check_image
from preflight import source as check_source
from preflight import task as check_task
from relay import MODEL, Bridge, read_ticket

GIT_ENV = {
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_AUTHOR_NAME": "fidelity-task-bootstrap",
    "GIT_AUTHOR_EMAIL": "bootstrap@invalid.local",
    "GIT_COMMITTER_NAME": "fidelity-task-bootstrap",
    "GIT_COMMITTER_EMAIL": "bootstrap@invalid.local",
    "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z",
    "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z",
}


class Clock:
    def __init__(self):
        self.origin = datetime.now(UTC)
        self.start = time.monotonic()
        self.extra = 0

    def __call__(self):
        return self.origin + timedelta(
            seconds=time.monotonic() - self.start + self.extra
        )


def prepare_task(work: Path, task: Path, image: str):
    """Only public instruction and a no-score bootstrap verifier enter source task download."""
    root = work / "worker-task"
    folder = root / "pastel"
    (folder / "environment").mkdir(parents=True)
    (folder / "tests").mkdir()
    (folder / "instruction.md").write_bytes((task / "instruction.md").read_bytes())
    # Local execution hardening only; the model still uses the original Legion tools.
    (folder / "environment/docker-compose.yaml").write_text(
        json.dumps(
            {
                "services": {
                    "main": {
                        "cap_drop": ["ALL"],
                        "security_opt": ["no-new-privileges:true"],
                        "pids_limit": 512,
                    }
                }
            }
        )
    )
    (folder / "task.toml").write_text(
        'version = "1.0"\n[metadata]\nauthor_name = "ProgramBench immutable instruction; local image adapter"\nauthor_email = "fidelity@invalid.local"\ndifficulty = "medium"\ncategory = "software-engineering"\ntags = ["programbench", "fidelity"]\n[agent]\ntimeout_sec = 7200\n[verifier]\ntimeout_sec = 5\n[environment]\ndocker_image = '
        + json.dumps(image)
        + '\ncpus = 2\nmemory_mb = 4096\nnetwork_mode = "no-network"\n'
    )
    # The original reference task's verifier sources and all 11 archives stay outside Workers.
    # No reward is produced here. Independent scoring is owned by the parent experiment.
    (folder / "tests/test.sh").write_text(
        "#!/bin/sh\n# Bootstrap only: no evaluator, tests or reward in this Worker.\nexit 0\n"
    )
    for args in [
        ("init", "--quiet", "--initial-branch", "main"),
        ("add", "-A"),
        ("commit", "-qm", "Public instruction and isolated image adapter"),
    ]:
        subprocess.run(
            ["git", "-C", str(root), *args],
            check=True,
            env={**os.environ, **GIT_ENV},
            capture_output=True,
        )
    sha = subprocess.check_output(
        ["git", "-C", str(root), "rev-parse", "HEAD"], text=True
    ).strip()
    return {
        "registry_commit": sha,
        "dataset": "ProgramBench-fdf7efad-instruction-only",
        "task": {"git_url": root.as_uri(), "git_commit_id": sha, "path": "pastel"},
    }


def export_git(work: Path):
    repository = (
        work / "workers/agents/_harbor/_worker/state/resources/local_repo/repo.git"
    )
    if not repository.is_dir():
        return {"available": False}

    def git(*args):
        return subprocess.check_output(
            ["git", "--git-dir=" + str(repository), *args], text=True
        ).strip()

    result = {
        "available": True,
        "head": git("rev-parse", "refs/heads/main"),
        "tree": git("rev-parse", "refs/heads/main^{tree}"),
        "files": git("ls-tree", "-r", "--name-only", "refs/heads/main").splitlines(),
        "log": git("log", "--format=fuller", "--stat", "refs/heads/main"),
    }
    subprocess.run(
        [
            "git",
            "--git-dir=" + str(repository),
            "bundle",
            "create",
            str(work / "final.bundle"),
            "--all",
        ],
        check=True,
        capture_output=True,
    )
    subprocess.run(
        [
            "git",
            "--git-dir=" + str(repository),
            "archive",
            "--format=tar",
            "--output=" + str(work / "final-source.tar"),
            "refs/heads/main",
        ],
        check=True,
        capture_output=True,
    )
    for file in ["final.bundle", "final-source.tar"]:
        result[file + "Sha256"] = hashlib.sha256((work / file).read_bytes()).hexdigest()
    return result


def narrow_env(work: Path):
    # Trusted upstream Worker needs Docker/Git/Python, never the developer's credential environment.
    home = work / "worker-home"
    home.mkdir()
    env = {
        key: os.environ[key]
        for key in [
            "PATH",
            "LANG",
            "LC_ALL",
            "TZ",
            "TMPDIR",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
        ]
        if key in os.environ
    }
    env.update(
        HOME=str(home),
        XDG_CONFIG_HOME=str(home / ".config"),
        PYTHONPATH=str(UP / "src"),
        PYTHONUNBUFFERED="1",
        PATH=str(Path(sys.executable).parent)
        + os.pathsep
        + os.environ.get("PATH", "/usr/bin:/bin"),
        LEGION_STATE_URL="",
        LEGION_HEALTH_INTERVAL="0",
    )
    return env


def docker_inventory(swarm: str):
    """Read only this launcher's unique container/network namespace; omit env secrets."""

    def docker(*args):
        return subprocess.check_output(["docker", *args], text=True, timeout=30)

    ids = docker("ps", "-aq", "--filter", "name=" + swarm + "-agent-").split()
    containers = []
    if ids:
        for row in json.loads(docker("inspect", *ids)):
            project = row["Config"]["Labels"].get("com.docker.compose.project", "")
            if not project.startswith(swarm + "-agent-"):
                raise RuntimeError("Unexpected Docker resource ownership")
            containers.append(
                {
                    "id": row["Id"],
                    "name": row["Name"],
                    "project": project,
                    "running": row["State"]["Running"],
                    "user": row["Config"]["User"],
                    "privileged": row["HostConfig"]["Privileged"],
                    "capDrop": row["HostConfig"]["CapDrop"],
                    "securityOpt": row["HostConfig"]["SecurityOpt"],
                    "pidsLimit": row["HostConfig"]["PidsLimit"],
                    "mounts": [
                        {k: mount[k] for k in ("Type", "Source", "Destination", "RW")}
                        for mount in row["Mounts"]
                    ],
                }
            )
    networks = []
    ids = docker("network", "ls", "-q", "--filter", "label=io.legion.run").split()
    if ids:
        for row in json.loads(docker("network", "inspect", *ids)):
            owner = row.get("Labels", {}).get("io.legion.run", "")
            if owner.startswith(swarm + "-agent-"):
                networks.append({"id": row["Id"], "name": row["Name"], "owner": owner})
    return {"containers": containers, "networks": networks}


def cleanup_docker(swarm: str):
    before = docker_inventory(swarm)
    for resource, command in (
        ("containers", ["rm", "-f"]),
        ("networks", ["network", "rm"]),
    ):
        for row in before[resource]:
            subprocess.run(
                ["docker", *command, row["id"]],
                check=True,
                capture_output=True,
                timeout=30,
            )
    return {"forcedRemoval": before, "remaining": docker_inventory(swarm)}


async def launch(args, work: Path, checked):
    controlled = None
    bridge = None
    server = None
    client = None
    store = None
    jobs = None
    result = {
        "mode": args.command,
        "preflight": checked,
        "startedAt": datetime.now(UTC).isoformat(),
        "completion": "incomplete",
        "model": MODEL,
        "reasoning": "medium",
        "configuredMetadata": {
            "contextWindow": 200000,
            "maxGeneration": 32768,
            "providerCapabilityClaim": False,
        },
        "substitutions": {
            "runtime": "original Legion with local Docker/LocalJobsClient, Pi1.5.0; original team default is Podman",
            "task": "pinned ProgramBench instruction and cleanroom image, not hidden evaluator files",
            "workWindow": "50min from first actual turn; final up to10min; normal20min interval and other source loop rules unchanged",
            "evaluation": "independent external evaluator only; local bootstrap verifier produces no score",
        },
    }
    clock = Clock()
    loop = asyncio.get_running_loop()
    task = asyncio.current_task()
    stopping = False

    def cease(signum):
        nonlocal stopping
        if not stopping:
            stopping = True
            result["cessationSignal"] = signal.Signals(signum).name
            task.cancel()

    for signum in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(signum, cease, signum)
    try:
        if args.command == "rehearse":
            from controlled import Controlled

            controlled = Controlled()
            controlled.start()
            root_url = controlled.url
            ticket = secrets.token_urlsafe(32)
            result["substitutions"]["model"] = (
                "controlled local Responses only; no external call"
            )
            result["substitutions"]["clock"] = (
                "actual initial turns/notice wake, then controlled jump to first_turn+50min"
            )
        else:
            root_url = args.relay_url
            ticket = read_ticket(Path(args.relay_token_file))
        gateway = json.loads(
            await asyncio.to_thread(
                subprocess.check_output,
                ["docker", "network", "inspect", "bridge"],
                timeout=30,
            )
        )[0]["IPAM"]["Config"][0]["Gateway"]
        # Setup bound180s; after first actual turn the route tightens to the60min team window.
        bridge = Bridge(root_url, ticket, gateway, work / "wire", args.seconds + 180)
        ticket = ""
        bridge.start()
        manifest = prepare_task(work, Path(args.task), checked["image"]["id"])
        spec = Spec.load(
            UP / "experiments/programbench/team.yaml",
            env={"N": "4", "SERVER_URL": bridge.url},
        )
        spec.name = "l-live-" + hashlib.sha256(str(work).encode()).hexdigest()[:12]
        spec.model = MODEL
        spec.environment.backend = "docker"
        spec.namespace = "local"
        # A hosted model is not a Hub checkpoint; the source Qwen revision cannot apply.
        spec.inference.revision = None
        spec.inference.api_format = "openai_responses"
        spec.inference.api_key_env = "LEGION_LIVE_BRIDGE_KEY"
        spec.inference.reasoning_effort = "medium"
        spec.inference.temperature = None
        spec.inference.top_p = None
        spec.inference.top_k = None
        spec.inference.context_window = 200000
        spec.inference.max_tokens = 32768
        spec.loop.while_.until = "50m"
        spec.loop.final.timeout = "10m"
        spec.limits.run_timeout_seconds = 3780
        spec.workers.env = {"HEARTBEAT_INTERVAL": "0.2", "FLUSH_INTERVAL": "0.2"}
        bundle = build_tool_bundle(spec.tools_dir, spec.tools, work / "tools.tar.gz")
        swarm = compile_spec(spec, manifest, bundle=bundle)
        result.update(
            swarm=swarm.swarm,
            taskManifest=manifest,
            toolBundleSha256=bundle.sha256,
            effectiveSpec=swarm.model_dump(mode="json"),
        )
        store = Store(work / "controller")
        jobs = LocalJobsClient(root=work / "workers", base_env=narrow_env(work))
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sock.listen(128)
        token = secrets.token_urlsafe(32)
        secret_source = {"LEGION_LIVE_BRIDGE_KEY": bridge.key}
        app = create_app(
            store, token, clock=clock, secret_source=secret_source, loop_interval=0
        )
        server = _Server(app, sock)
        await server.start()
        url = "http://127.0.0.1:" + str(sock.getsockname()[1])
        settings = Settings(public_url=url, token=token, secret_source=secret_source)
        client = httpx.AsyncClient(
            base_url=url,
            headers={"Authorization": "Bearer " + token},
            timeout=30,
            trust_env=False,
        )
        reply = await client.put(
            "/swarms/" + swarm.swarm, json=swarm.model_dump(mode="json")
        )
        reply.raise_for_status()
        beginning = time.monotonic()
        first_wall = None
        advanced = False
        while True:
            await asyncio.to_thread(reconcile, store, jobs, clock(), settings)
            app.state.loops.tick()
            agents = store.list_agents(swarm.swarm)
            state = store.get_loops(swarm.swarm).get("agent", {})
            first = state.get("first_turn_at")
            if first and first_wall is None:
                first_wall = time.monotonic() - max(0, clock().timestamp() - first)
                result["firstTurnAt"] = datetime.fromtimestamp(first, UTC).isoformat()
                if args.command == "run":
                    bridge.expire_after(first_wall + args.seconds - time.monotonic())
            phases = {
                a["name"]: (store.get_loop_agent(a["name"]) or {}).get("final")
                for a in agents
            }
            if (
                args.command == "rehearse"
                and not advanced
                and len(agents) == 4
                and all(a["hb_state"] == "idle" for a in agents)
                and next(a["turns"] for a in agents if a["name"] == "agent-002") >= 2
            ):
                target = datetime.fromtimestamp(first + 3000, UTC)
                clock.extra += (target - clock()).total_seconds() + 0.001
                advanced = True
                deadline = time.monotonic() + 10
                while any(
                    (a.get("last_heartbeat") or 0) < target.timestamp()
                    for a in store.list_agents(swarm.swarm)
                ):
                    if time.monotonic() > deadline:
                        raise RuntimeError(
                            "Actual Worker heartbeat failed to cross rehearsal clock boundary"
                        )
                    await asyncio.sleep(0.05)
            if len(phases) == 4 and all(
                value in ("done", "skipped") for value in phases.values()
            ):
                result["completion"] = "source_final_settled"
                break
            if first_wall is None and time.monotonic() - beginning >= 180:
                result["completion"] = "setup_timeout"
                break
            if (
                args.command == "run"
                and first_wall is not None
                and time.monotonic() >= first_wall + args.seconds
            ):
                app.state.loops.tick()
                result["completion"] = "team_deadline"
                break
            if (
                args.command == "rehearse"
                and time.monotonic() - beginning >= args.seconds
            ):
                result["completion"] = "rehearsal_timeout"
                break
            await asyncio.sleep(0.2)
        result["agents"] = store.list_agents(swarm.swarm)
        result["loop"] = (await client.get("/swarms/" + swarm.swarm + "/loop")).json()
        result["workerEvents"] = {
            a["name"]: store.read_events(a["name"], 0, 1000000)
            for a in result["agents"]
        }
        result["snapshot"] = (await client.get("/swarms/" + swarm.swarm)).json()
        result["dockerBeforeCleanup"] = await asyncio.to_thread(
            docker_inventory, swarm.swarm
        )
    except BaseException as error:  # noqa: BLE001 - cancellation must preserve cleanup evidence
        result["failure"] = {"type": type(error).__name__, "message": str(error)}
        traceback.print_exc()
    finally:
        # Close the scoped model route first; cleanup can no longer create paid calls.
        if bridge is not None:
            await asyncio.to_thread(bridge.close)
            result["wireCalls"] = bridge.calls
        if controlled is not None:
            controlled.close()
            result["controlledActions"] = controlled.calls
        if jobs is not None:
            for job in list(jobs.procs):
                jobs.cancel(job, namespace="local")
            await asyncio.to_thread(jobs.wait_all, 95)
            if jobs.alive():
                await asyncio.to_thread(jobs.kill_all, 0)
            result["cleanup"] = {
                "workers": {p.worker_id: p.popen.poll() for p in jobs.procs.values()}
            }
        if "swarm" in result:
            try:
                result.setdefault("cleanup", {})["docker"] = await asyncio.to_thread(
                    cleanup_docker, result["swarm"]
                )
            except (
                OSError,
                ValueError,
                RuntimeError,
                subprocess.SubprocessError,
            ) as error:
                result["cleanupError"] = str(error)
                result.setdefault(
                    "failure", {"type": "CleanupError", "message": str(error)}
                )
        # Freeze only after untrusted clients are stopped: a live publisher could race an export.
        try:
            result["gitBeforeCleanup"] = export_git(work)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            result["gitExportError"] = str(error)
        # Capture the last events even if setup, expiry or a native error interrupted delivery.
        if store is not None and "swarm" in result:
            rows = store.list_agents(result["swarm"])
            result["lastWorkerEvents"] = {
                a["name"]: store.read_events(a["name"], 0, 1000000) for a in rows
            }
            result["lastAgents"] = rows
        if client is not None:
            await client.aclose()
        if server is not None:
            await server.stop()
        if store is not None:
            store.close()
        try:
            result["sourceAfter"] = check_source(UP)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            result["sourceAfterError"] = str(error)
            result.setdefault(
                "failure", {"type": "SourceChanged", "message": str(error)}
            )
        result["finishedAt"] = datetime.now(UTC).isoformat()
        (work / "run.json").write_text(json.dumps(result, indent=2))
        for signum in (signal.SIGTERM, signal.SIGINT):
            loop.remove_signal_handler(signum)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["run", "rehearse", "preflight"])
    parser.add_argument("--work", required=True)
    parser.add_argument("--seconds", type=int, default=3600)
    parser.add_argument("--image", required=True)
    parser.add_argument("--task", required=True)
    parser.add_argument("--relay-url")
    parser.add_argument("--relay-token-file")
    args = parser.parse_args()
    if args.command == "run" and (
        args.seconds != 3600 or not args.relay_url or not args.relay_token_file
    ):
        parser.error(
            "run requires exactly --seconds3600, --relay-url and --relay-token-file"
        )
    if args.command == "rehearse" and not 30 <= args.seconds <= 180:
        parser.error("rehearsal duration must be30 through180 seconds")
    work = Path(args.work).resolve()
    allowed = ROOT / "experiments/fidelity"
    if work.parent != allowed or not work.name.startswith("l-live-"):
        parser.error(
            "work must be a fresh ignored experiments/fidelity/l-live-* directory"
        )
    ignored = subprocess.run(
        ["git", "-C", str(ROOT), "check-ignore", "--quiet", str(work)],
        check=False,
    )
    if ignored.returncode != 0:
        parser.error("work must be ignored by Git before collecting private evidence")
    if work.exists() and any(work.iterdir()):
        parser.error("work directory must be empty")
    work.mkdir(parents=True, exist_ok=True)
    work.chmod(0o700)
    checked = {
        "source": check_source(UP),
        "task": check_task(Path(args.task).resolve()),
        "image": check_image(args.image),
    }
    (work / "preflight.json").write_text(json.dumps(checked, indent=2))
    if args.command == "preflight":
        print(json.dumps({"preflight": "passed", "work": str(work)}))
        return
    with (
        (work / "launcher.log").open("w", buffering=1) as log,
        contextlib.redirect_stdout(log),
        contextlib.redirect_stderr(log),
    ):
        result = asyncio.run(launch(args, work, checked))
    print(
        json.dumps(
            {
                "work": str(work),
                "completion": result["completion"],
                "failure": result.get("failure"),
                "final": result.get("gitBeforeCleanup", {}).get("head"),
                "wireCalls": len(result.get("wireCalls", [])),
            }
        )
    )
    if result.get("failure") or result["completion"] in (
        "setup_timeout",
        "rehearsal_timeout",
    ):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
