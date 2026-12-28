#!/usr/bin/env python3
"""Operate an isolated original Agensh Codex/Pandoc arm; never supplies paid credentials itself."""

from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
import shutil
import signal
import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
from common import (
    IMAGES,
    REVISION,
    TASK,
    TASK_IMAGE,
    call,
    digest,
    module,
    prepare,
    source,
    write_json,
)
from controlled import ControlledModel
from relay import ScopedRelay


class Deployment:
    def __init__(
        self, work, seconds, relay_url, relay_token, rehearsal=False, start_marker=None
    ):
        self.work = Path(work).resolve()
        self.root = source(self.work)
        self.seconds = seconds
        self.rehearsal = rehearsal
        self.marker = start_marker
        self.project = "agensh-fid-" + secrets.token_hex(5)
        self.profile = "reference"
        self.data = self.work / "data" / self.profile
        self.compose = self.work / "compose.json"
        self.host = None
        self.runtime = None
        self.runtime_thread = None
        self.start_ms = 0
        self.cancelled = threading.Event()
        self.relay = None
        self.owned = []
        self.logs = self.work / "service-logs"
        self.logs.mkdir(exist_ok=True)
        self.egress_network = self.project + "_egress"
        call(
            "docker",
            "network",
            "create",
            "--internal",
            "--label",
            "com.docker.compose.project=" + self.project,
            "--label",
            "com.docker.compose.network=egress",
            self.egress_network,
        )
        try:
            bridge = json.loads(
                call("docker", "network", "inspect", self.egress_network).stdout
            )[0]["IPAM"]["Config"][0]["Gateway"]
            self.relay = ScopedRelay(relay_url, relay_token, bridge, self.work).start()
        except BaseException:
            call("docker", "network", "rm", self.egress_network, check=False)
            raise

    def dc(self, *args, timeout=1200, check=True):
        return call(
            "docker",
            "compose",
            "--project-name",
            self.project,
            "--project-directory",
            self.root / "core/docker",
            "-f",
            self.compose,
            *args,
            timeout=timeout,
            check=check,
            log=self.work / "compose-last.log",
        )

    def render(self):
        secret = lambda: secrets.token_hex(24)
        values = {
            "PROFILE": self.profile,
            "DATA_ROOT": str(self.work / "data"),
            "ORG_NAME": "team",
            "REPOS": "main",
            "PBENCH_WORKERS_PER_TEAM": "4",
            "AGENT_IMAGE": IMAGES["agent"],
            "MINI_ROUTER_IMAGE": IMAGES["router"],
            "BOARD_IMAGE": IMAGES["board"],
            "BOOTSTRAP_IMAGE": IMAGES["bootstrap"],
            "SECRET_SERVICE_IMAGE": IMAGES["secret"],
            "AGENT_HARNESS": "codex",
            "HARNESS_VERSION": "0.180.0",
            "LLM_MODEL": "gpt-6.1-sol",
            "REASONING_EFFORT": "medium",
            "ANTHROPIC_BASE_URL": "http://egress-proxy:4180",
            "ANTHROPIC_API_KEY": "local-proxy-no-auth",
            "GITEA_ADMIN_USER": "chairman",
            "GITEA_ADMIN_PASSWORD": secret(),
            "MATTERMOST_ADMIN_USER": "mmadmin",
            "MATTERMOST_ADMIN_PASSWORD": secret(),
            "MYSQL_ROOT_PASSWORD": secret(),
            "MYSQL_PASSWORD": secret(),
            "SECRET_SERVICE_INTERNAL_AUTH": secret(),
            "EDGE_HTTP_PORT": "18080",
            "EDGE_MM_PORT": "18081",
            "PBENCH_LLM_UPSTREAM": self.relay.url,
            "UPSTREAM_AUTH_TOKEN": self.relay.key,
            "UPSTREAM_RETRY_ATTEMPTS": "1",
            "AGENSH_RUN_NETWORK": "offline",
            "PBENCH_BIN": str(self.work / "assets/executable"),
            "WORKER_CPUS": "4",
            "WORKER_MEMORY": "8g",
            "JOBS": "4",
            "AGENT_SHUTDOWN_ARCHIVE_IGNORED": "false",
        }
        self.values = values
        from harness_config import load_config

        generator = module(
            "fidelity_live_compose", self.root / "core/tools/gen_compose_prod.py"
        )
        original = generator.load_profile

        def deployment_profile(name):
            p = original(name)
            p["slice"] = ""
            p["subnets"] = {}
            p["host_gateway"] = False
            return p

        generator.load_profile = deployment_profile
        text = generator.build(4, settings=load_config(environ=values), environ=values)
        envfile = self.work / "compose.env"
        envfile.write_text("".join(k + "=" + v + "\n" for k, v in values.items()))
        envfile.chmod(0o600)
        yaml = self.work / "compose.original.yml"
        yaml.write_text(text)
        yaml.chmod(0o600)
        raw = call(
            "docker",
            "compose",
            "--project-name",
            self.project,
            "--project-directory",
            self.root / "core/docker",
            "--env-file",
            envfile,
            "-f",
            yaml,
            "config",
            "--format",
            "json",
            log=self.work / "compose-config.log",
        )
        cfg = json.loads(raw.stdout)
        cfg["name"] = self.project
        cfg["services"].pop("nginx-edge", None)
        cfg["networks"].pop("edge", None)
        cfg["networks"]["egress"]["internal"] = True
        for name, service in cfg["services"].items():
            service.pop("build", None)
            service.pop("ports", None)
            service.pop("cgroup_parent", None)
            service.pop("extra_hosts", None)
            service["restart"] = "no"
            service["labels"] = {
                **service.get("labels", {}),
                "anyswarm.fidelity.live": self.project,
            }
            service["pids_limit"] = 512 if name.startswith("agent-") else 256
            if name.startswith("mini-router-"):
                service["mem_limit"] = "2g"
                service["memswap_limit"] = "2g"
                service["cpus"] = 1
            elif not name.startswith("agent-"):
                service["mem_limit"] = "2g"
                service["cpus"] = 2
        write_json(self.compose, cfg, True)
        self.cfg = cfg
        self.data.mkdir(parents=True, exist_ok=True)
        # Only this run's writable state is initialized. No host system settings are changed.
        setup = 'import os,pathlib\nr=pathlib.Path("/data")\nfor d in ["mattermost/data","mattermost/logs","mattermost/config","mattermost/plugins"]:\n p=r/d;p.mkdir(parents=True,exist_ok=True);os.chown(p,2000,2000);p.chmod(0o755)\nfor n in range(1,5):\n for d in [f"agents/team-worker{n}/home/group-messages",f"acp/team-worker{n}"]:\n  p=r/d;p.mkdir(parents=True,exist_ok=True);os.chown(p,10000,10000);p.chmod(0o755)\n'
        call(
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "-v",
            str(self.data) + ":/data",
            "python:3.13-slim",
            "python3",
            "-c",
            setup,
        )
        (self.data / "control").mkdir(exist_ok=True)
        shutil.copytree(
            self.work / "prompt-export", self.data / "skills/shared", dirs_exist_ok=True
        )

    def request(self, service, method, path, body=None):
        status, value = self.host.relay.request(service, method, path, body)
        if not 200 <= status < 300:
            raise RuntimeError(f"{service} {method} {path} returned {status}")
        return value

    def bootstrap(self):
        self.render()
        self.dc(
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "600",
            "mysql",
            "gitea",
            "mattermost",
            "board-service",
            "secret-service",
            "egress-proxy",
        )
        from skills.infra.docker_host import DockerHost
        from skills.infra.host import RunConfig
        from tasks.programbench.skill_pack import config

        self.run_cfg = RunConfig(
            task="programbench",
            project=self.project,
            data=self.data,
            start_ms=0,
            seconds=self.seconds,
            org="team",
            repository="main",
            board="pbench-top",
            workers=[f"team-worker{i}" for i in range(1, 5)],
            config_file="tasks/programbench/skill_pack.py",
            docker=["docker"],
            agent={
                "image": IMAGES["agent"],
                "environment": {
                    k: self.values[k]
                    for k in [
                        "AGENT_HARNESS",
                        "HARNESS_VERSION",
                        "LLM_MODEL",
                        "REASONING_EFFORT",
                        "ANTHROPIC_BASE_URL",
                        "ANTHROPIC_API_KEY",
                    ]
                },
            },
        )
        self.run_cfg.directory = self.data / "skills"
        self.host = DockerHost(self.run_cfg)
        # Preserve the cleanroom seed bytes. API publication is operator setup, never a worker action.
        for path in sorted((self.work / "seed").iterdir()):
            if not path.is_file():
                continue
            try:
                old = self.request(
                    "gitea", "GET", "/repos/team/main/contents/" + path.name
                )
            except RuntimeError:
                old = None
            payload = {
                "content": base64.b64encode(path.read_bytes()).decode(),
                "message": "pbench: seed cleanroom workspace (" + TASK + ")",
                "branch": "main",
            }
            if old:
                payload["sha"] = old["sha"]
            self.request(
                "gitea",
                "PUT" if old else "POST",
                "/repos/team/main/contents/" + path.name,
                payload,
            )
        team = self.request("mattermost", "GET", "/teams/name/team")
        channel = self.request(
            "mattermost",
            "POST",
            "/channels",
            {
                "team_id": team["id"],
                "name": "pbench-task",
                "display_name": "ProgramBench task",
                "type": "O",
            },
        )
        for worker in self.run_cfg.workers:
            user = self.request("mattermost", "GET", "/users/username/" + worker)
            self.request(
                "mattermost",
                "POST",
                "/channels/" + channel["id"] + "/members",
                {"user_id": user["id"]},
            )
        self.team = team
        self.channel = channel
        self.run_cfg.channel = channel["id"]
        brief = (
            (self.root / "tasks/programbench/prompts/task_brief.txt")
            .read_text()
            .replace("${TASK}", TASK)
        )
        self.kickoff = (
            (self.work / "prompt-export/prompts/kickoff.txt")
            .read_text()
            .replace("${TASK_BRIEF}", brief)
        )
        self.request(
            "gitea",
            "POST",
            "/repos/team/main/issues",
            {"title": "ProgramBench: " + TASK, "body": brief},
        )
        (self.data / "control/task_brief.md").write_text(brief)
        self.start_ms = int(time.time() * 1000)
        self.run_cfg.start_ms = self.start_ms
        from run_control import write_control

        write_control(
            self.data / "control/run.json",
            self.start_ms,
            self.seconds,
            {"team_id": team["id"], "channel_id": channel["id"]},
        )
        self.run_cfg.directory = self.data / "skills"
        write_json(self.data / "skills/run.json", self.run_cfg.to_dict())
        from skills.infra.runtime import Runtime

        self.runtime = Runtime(
            config, self.host, run_config=self.run_cfg, directory=self.run_cfg.directory
        )

    def activate(self):
        self.relay.arm(self.seconds)
        marker = {
            "startMs": self.start_ms,
            "deadlineMs": self.start_ms + int(self.seconds * 1000),
            "workers": 4,
            "model": "gpt-6.1-sol",
            "effort": "medium",
            "variant": "original Agensh Codex0.180.0",
        }
        write_json(self.work / "team-start.json", marker)
        if self.marker:
            write_json(self.marker, marker)
        self.runtime_thread = threading.Thread(
            target=self.runtime.run_forever, daemon=True
        )
        self.runtime_thread.start()
        self.dc(
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "300",
            *[f"agent-worker{i}" for i in range(1, 5)],
            *[f"mini-router-worker{i}" for i in range(1, 5)],
        )
        admin = self.request("mattermost", "GET", "/users/username/mmadmin")
        self.wakes = []
        for n, worker in enumerate(self.run_cfg.workers):
            target = self.start_ms / 1000 + n * 30
            while time.time() < target:
                if self.cancelled.wait(min(0.2, target - time.time())):
                    return
            user = self.request("mattermost", "GET", "/users/username/" + worker)
            direct = self.request(
                "mattermost", "POST", "/channels/direct", [admin["id"], user["id"]]
            )
            post = self.request(
                "mattermost",
                "POST",
                "/posts",
                {"channel_id": direct["id"], "message": self.kickoff},
            )
            self.wakes.append(
                {
                    "worker": worker,
                    "plannedMs": n * 30000,
                    "actualMs": int(time.time() * 1000) - self.start_ms,
                    "postId": post["id"],
                }
            )
            write_json(self.work / "wakes.json", self.wakes)

    def export(self):
        capture_started_ms = int(time.time() * 1000)
        head = self.request("gitea", "GET", "/repos/team/main/branches/main")["commit"][
            "id"
        ]
        self.deadline_head = head
        sha_responded_ms = int(time.time() * 1000)
        write_json(
            self.work / "frozen-head.json",
            {
                "head": head,
                "atMs": sha_responded_ms,  # Legacy atMs is the SHA response boundary.
                "captureStartedAt": capture_started_ms,
                "shaRespondedAt": sha_responded_ms,
                "deadlineMs": self.start_ms + int(self.seconds * 1000),
            },
        )
        default = self.project + "_default"
        directory = self.work / "export"
        directory.mkdir(exist_ok=True)
        script = (
            'import os,base64,subprocess\nt=open("/tokens/admin.token").read().strip()\ne={**os.environ,"GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null","GIT_CONFIG_COUNT":"2","GIT_CONFIG_KEY_0":"credential.helper","GIT_CONFIG_VALUE_0":"","GIT_CONFIG_KEY_1":"http.extraHeader","GIT_CONFIG_VALUE_1":"Authorization: Basic "+base64.b64encode(("chairman:"+t).encode()).decode()}\nsubprocess.run(["git","clone","http://gitea:3000/team/main.git","/tmp/frozen"],env=e,check=True)\nsubprocess.run(["git","-C","/tmp/frozen","checkout","--detach","'
            + head
            + '"],env=e,check=True)\nsubprocess.run(["python3","/source/tasks/programbench/scripts/pbench_submission.py","export","--from-dir","/tmp/frozen","--task","'
            + TASK
            + '","--out-dir","/export"],env=e,check=True)\n'
        )
        call(
            "docker",
            "run",
            "--rm",
            "--network",
            default,
            "--label",
            "anyswarm.fidelity.live=" + self.project,
            "-v",
            str(self.root) + ":/source:ro",
            "-v",
            str(self.data / "tokens") + ":/tokens:ro",
            "-v",
            str(directory) + ":/export",
            IMAGES["export"],
            "python3",
            "-c",
            script,
            log=self.work / "export.log",
        )
        archive = directory / TASK / "submission.tar.gz"
        sha256 = digest(archive)
        archive_ready_ms = int(time.time() * 1000)
        timing = {"head": head, "atMs": sha_responded_ms, "captureStartedAt": capture_started_ms,
                  "shaRespondedAt": sha_responded_ms, "archiveReadyAt": archive_ready_ms,
                  "deadlineMs": self.start_ms + int(self.seconds * 1000)}
        write_json(self.work / "frozen-head.json", timing)
        return {**timing, "sha256": sha256, "bytes": archive.stat().st_size}

    def collect(self):
        raw = self.dc("ps", "-a", "--format", "json").stdout.decode().strip()
        try:
            rows = json.loads(raw or "[]")
        except json.JSONDecodeError:
            rows = [json.loads(line) for line in raw.splitlines() if line.strip()]
        if isinstance(rows, dict):
            rows = [rows]
        for row in rows:
            name = row.get("Name")
            service = row.get("Service")
            if name and service:
                call(
                    "docker",
                    "logs",
                    name,
                    check=False,
                    log=self.logs / (service + ".log"),
                )
                if service.startswith("agent-worker"):
                    target = self.logs / (service + "-AGENTS.md")
                    call("docker", "cp", name + ":/work/AGENTS.md", target, check=False)
                    if target.exists():
                        target.chmod(0o600)
        return {"services": len(rows), "wakes": getattr(self, "wakes", [])}

    def close(self):
        self.cancelled.set()
        if self.runtime:
            self.runtime.cancelled.set()
        # Original shutdown order: routers first, workers archive while services remain live.
        if self.compose.exists():
            self.dc(
                "stop",
                "--timeout",
                "10",
                *[f"mini-router-worker{i}" for i in range(1, 5)],
                check=False,
            )
            self.dc(
                "stop",
                "--timeout",
                "180",
                *[f"agent-worker{i}" for i in range(1, 5)],
                timeout=240,
                check=False,
            )
        if self.runtime_thread:
            self.runtime_thread.join(timeout=60)
        elif self.host:
            self.host.shutdown()
        if self.compose.exists():
            try:
                self.collect()
            except Exception:
                pass
            self.dc(
                "down", "--volumes", "--remove-orphans", "--timeout", "10", check=False
            )
        if self.relay:
            self.relay.close()
        remaining = call(
            "docker",
            "ps",
            "-aq",
            "--filter",
            "label=com.docker.compose.project=" + self.project,
        ).stdout.strip()
        networks = call(
            "docker",
            "network",
            "ls",
            "-q",
            "--filter",
            "label=com.docker.compose.project=" + self.project,
        ).stdout.strip()
        if remaining or networks:
            raise RuntimeError("Experiment-owned resources remain")
        prepared = json.loads((self.work / "prepared.json").read_text())
        unchanged = all(
            digest(self.root / name) == expected
            for name, expected in prepared["sourceFiles"].items()
        )
        if not unchanged:
            raise RuntimeError(
                "Pinned upstream tracked source changed during deployment"
            )
        write_json(
            self.work / "cleanup.json",
            {
                "containersRemoved": True,
                "networksRemoved": True,
                "relayStopped": True,
                "upstreamTrackedUnchanged": unchanged,
            },
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["prepare", "rehearse", "run"])
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--source", type=Path, default=os.environ.get("AGENSH_REF"))
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--seconds", type=int)
    parser.add_argument("--relay-url")
    parser.add_argument("--relay-token-file", type=Path)
    parser.add_argument("--start-marker", type=Path)
    args = parser.parse_args()
    args.work = args.work.resolve()
    if args.command == "prepare":
        if not args.source:
            parser.error("--source or AGENSH_REF is required")
        prepare(args.work, args.source, args.build)
        print(json.dumps({"prepared": True, "work": str(args.work)}))
        return
    if not (args.work / "prepared.json").exists():
        if not args.source:
            parser.error("Prepare first, or provide --source")
        prepare(args.work, args.source, args.build)
    prepared = json.loads((args.work / "prepared.json").read_text())
    if prepared.get("upstream") != REVISION:
        parser.error("Prepared source revision differs")
    if not prepared.get("sourceFiles"):
        parser.error("Prepare again to record source fingerprints")
    for name, expected in prepared["sourceFiles"].items():
        if digest(args.work / "upstream" / name) != expected:
            parser.error("Prepared source changed: " + name)
    for name, expected in prepared["images"].items():
        image = TASK_IMAGE if name == "task" else IMAGES[name]
        actual = json.loads(call("docker", "image", "inspect", image).stdout)[0]["Id"]
        if actual != expected:
            parser.error("Prepared image changed: " + name)
    if (args.work / "team-start.json").exists():
        parser.error("Each run requires a fresh work directory")
    seconds = args.seconds or (150 if args.command == "rehearse" else 1800)
    if args.command == "run" and seconds != 1800:
        parser.error("Paid variant work window must be 1800 seconds")
    controlled = None
    if args.command == "rehearse":
        controlled = ControlledModel(work=args.work).start()
        url = controlled.url
        token = "controlled-not-paid"
    else:
        if not args.relay_url or not args.relay_token_file:
            parser.error("Run requires scoped relay URL and token file")
        if args.relay_token_file.stat().st_mode & 0o077:
            parser.error("Token file must be private0600")
        url = args.relay_url
        token = args.relay_token_file.read_text().strip()
    deployment = Deployment(
        args.work, seconds, url, token, args.command == "rehearse", args.start_marker
    )
    summary = {
        "status": "failed",
        "variant": "original Agensh Codex0.180.0 controlled rehearsal"
        if controlled
        else "original Agensh Codex0.180.0 gpt-6.1-sol medium",
        "seconds": seconds,
        "workers": 4,
    }

    def stop(*_):
        deployment.cancelled.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        deployment.bootstrap()
        deployment.activate()
        deadline = deployment.start_ms / 1000 + seconds
        while time.time() < deadline and not deployment.cancelled.wait(
            min(0.5, max(0, deadline - time.time()))
        ):
            pass
        summary["submission"] = deployment.export()
        summary["observed"] = deployment.collect()
        summary["modelRequests"] = list(deployment.relay.requests)
        summary["status"] = "cancelled" if deployment.cancelled.is_set() else "complete"
    finally:
        deployment.close()
        if controlled:
            summary["controlled"] = {
                "sessions": len(controlled.sessions),
                "requests": len(controlled.requests),
                "nativeMarkerSessions": len(
                    {
                        x["session"]
                        for x in controlled.requests
                        if x.get("hasNativeMarker")
                    }
                ),
                "boardAdmissionSessions": len(
                    {
                        x["session"]
                        for x in controlled.requests
                        if x.get("hasBoardAdmission")
                    }
                ),
            }
            controlled.close()
            if summary["status"] == "complete" and (
                summary["controlled"]["sessions"] != 4
                or summary["controlled"]["nativeMarkerSessions"] != 4
                or summary["controlled"]["boardAdmissionSessions"] != 4
            ):
                summary["status"] = "inconclusive"
        write_json(args.work / "summary.json", summary)
    if summary["status"] != "complete":
        raise RuntimeError("Run did not complete; see private summary.json")
    print(
        json.dumps(
            {
                "variant": summary["variant"],
                "seconds": seconds,
                "workers": 4,
                "cleanup": True,
                "submission": summary.get("submission"),
                "controlled": summary.get("controlled"),
            }
        )
    )


if __name__ == "__main__":
    main()
