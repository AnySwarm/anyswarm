from __future__ import annotations
import asyncio, contextlib, json, os, sys, hashlib, socket, subprocess, threading, time, re, traceback
from datetime import datetime, UTC, timedelta
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

UP = Path(os.environ["LEGION_REF"]).resolve()
sys.path.insert(0, str(UP / "src"))
from legion.controller.api import create_app
from legion.controller.local import LocalJobsClient
from legion.controller.localrun import _Server
from legion.controller.reconcile import Settings, reconcile
from legion.controller.store import Store
from legion.harbor.spec import Spec, compile_spec
import httpx

BASE = {
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_AUTHOR_NAME": "controlled",
    "GIT_AUTHOR_EMAIL": "controlled@invalid.local",
    "GIT_COMMITTER_NAME": "controlled",
    "GIT_COMMITTER_EMAIL": "controlled@invalid.local",
    "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z",
    "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z",
}


class Clock:
    def __init__(self):
        self.start = datetime.now(UTC)
        self.mono = time.monotonic()
        self.extra = 0

    def __call__(self):
        return self.start + timedelta(seconds=time.monotonic() - self.mono + self.extra)


class ControlledModel(ThreadingHTTPServer):
    def __init__(self, folder, inputs, bridge):
        super().__init__((bridge, 0), Handler)
        self.folder = folder
        self.calls = []
        self.n = 0
        self.inputs = inputs


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/v1/models":
            value = {
                "object": "list",
                "data": [
                    {"id": "Qwen/Qwen3.5-9B", "object": "model", "max_model_len": 32768}
                ],
            }
            payload = json.dumps(value).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return
        packet = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.n += 1
        seq = self.server.n
        messages = packet["messages"]
        content = lambda c: (
            c
            if isinstance(c, str)
            else "\n".join(x.get("text", "") for x in (c or []) if isinstance(x, dict))
        )
        joined = "\n".join(content(m.get("content")) for m in messages)
        found = re.search(r"You are (agent-\d+),", joined)
        actor = found.group(1) if found else "unknown"
        latest_user = next(
            (
                content(m.get("content"))
                for m in reversed(messages)
                if m["role"] == "user"
            ),
            "",
        )
        final = "The run is ending." in latest_user
        tool_after = False
        for item in reversed(messages):
            if item["role"] == "user":
                break
            if item["role"] == "tool":
                tool_after = True
                break
        command = None
        if not tool_after:
            if final:
                command = self.server.inputs["actions"]["final"]
            elif not any(m["role"] == "assistant" for m in messages):
                command = self.server.inputs["actions"]["initial"][actor]
            else:
                command = self.server.inputs["actions"]["continuation"][actor]
        event = {
            "seq": seq,
            "actor": actor,
            "final": final,
            "at": time.time(),
            "request": packet,
            "command": command,
        }
        self.server.calls.append(event)
        (self.server.folder / "requests.json").write_text(
            json.dumps(self.server.calls, indent=2)
        )
        if seq > 64:
            self.send_error(429)
            return
        common = {
            "id": "controlled-" + str(seq),
            "object": "chat.completion.chunk",
            "created": int(time.time()),
            "model": "Qwen/Qwen3.5-9B",
        }
        chunks = [
            {
                **common,
                "choices": [
                    {"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}
                ],
            }
        ]
        if command:
            chunks.append(
                {
                    **common,
                    "choices": [
                        {
                            "index": 0,
                            "delta": {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": "call-" + str(seq),
                                        "type": "function",
                                        "function": {
                                            "name": "bash",
                                            "arguments": json.dumps(
                                                {"command": command, "timeout": 60}
                                            ),
                                        },
                                    }
                                ]
                            },
                            "finish_reason": None,
                        }
                    ],
                }
            )
            end = "tool_calls"
        else:
            chunks.append(
                {
                    **common,
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"content": "Completed the controlled turn."},
                            "finish_reason": None,
                        }
                    ],
                }
            )
            end = "stop"
        chunks.append(
            {
                **common,
                "choices": [{"index": 0, "delta": {}, "finish_reason": end}],
                "usage": {
                    "prompt_tokens": 100,
                    "completion_tokens": 20,
                    "total_tokens": 120,
                },
            }
        )
        payload = (
            "".join("data: " + json.dumps(v) + "\n\n" for v in chunks)
            + "data: [DONE]\n\n"
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


async def run(root, packet):
    folder = Path(packet["work"])
    inputs = packet["input"]
    folder.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(
            ["docker", "compose", "version"], check=True, capture_output=True
        )
        bridge = json.loads(
            subprocess.check_output(["docker", "network", "inspect", "bridge"])
        )[0]["IPAM"]["Config"][0]["Gateway"]
        image = json.loads(
            subprocess.check_output(
                [
                    "docker",
                    "image",
                    "inspect",
                    os.environ.get("LEGION_NATIVE_IMAGE", inputs["image"]),
                ]
            )
        )[0]["Id"]
    except (FileNotFoundError, subprocess.CalledProcessError) as error:
        return {
            "blocked": "Native Legion Worker requires Docker and the pinned Pi 1.5.0 image; build reference/legion/native.Dockerfile first",
            "events": [],
            "raw": {"reason": str(error)},
        }
    model = ControlledModel(folder, inputs, bridge)
    model_thread = threading.Thread(target=model.serve_forever, daemon=True)
    model_thread.start()
    endpoint = "http://" + bridge + ":" + str(model.server_port) + "/v1"
    taskroot = folder / "task-source"
    task = taskroot / "arithmetic"
    (task / "environment").mkdir(parents=True)
    (task / "tests").mkdir()
    (task / "instruction.md").write_text(inputs["instruction"])
    (task / "task.toml").write_text(
        'version = "1.0"\n[metadata]\nauthor_name = "fidelity"\nauthor_email = "fidelity@invalid.local"\ndifficulty = "easy"\ncategory = "software-engineering"\ntags = ["fidelity"]\n[agent]\ntimeout_sec = 240\n[verifier]\ntimeout_sec = 30\n[environment]\ndocker_image = "'
        + image
        + '"\ncpus = 2\nmemory_mb = 2048\nnetwork_mode = "no-network"\n'
    )
    (task / "tests/test.sh").write_text(
        "#!/bin/sh\nmkdir -p /logs/verifier\nprintf 1 > /logs/verifier/reward.txt\n"
    )
    for args in [
        ("init", "--quiet", "--initial-branch", "main"),
        ("add", "-A"),
        ("commit", "-qm", "Controlled arithmetic task"),
    ]:
        subprocess.run(
            ["git", "-C", str(taskroot), *args], env={**os.environ, **BASE}, check=True
        )
    sha = subprocess.check_output(
        ["git", "-C", str(taskroot), "rev-parse", "HEAD"], text=True
    ).strip()
    spec = Spec.load(
        UP / "experiments/programbench/team.yaml",
        env={"N": "4", "SERVER_URL": endpoint},
    )
    spec.environment.backend = "docker"
    spec.workers.env = {"HEARTBEAT_INTERVAL": "0.2", "FLUSH_INTERVAL": "0.2"}
    spec.limits.agent_timeout_seconds = 240
    spec.limits.agent_max_turns = 16
    spec.limits.command_timeout_seconds = 90
    spec.namespace = "local"
    manifest = {
        "registry_commit": sha,
        "dataset": "controlled-local@1",
        "task": {
            "git_url": taskroot.as_uri(),
            "git_commit_id": sha,
            "path": "arithmetic",
        },
    }
    from legion.harbor.tools.bundle import build_tool_bundle

    bundle = build_tool_bundle(spec.tools_dir, spec.tools, folder / "tools.tar.gz")
    swarm = compile_spec(spec, manifest, bundle=bundle)
    clock = Clock()
    store = Store(folder / "controller")
    base_env = {
        k: v
        for k, v in os.environ.items()
        if not any(
            s in k.upper()
            for s in (
                "TOKEN",
                "KEY",
                "BASE_URL",
                "NUROUTER",
                "CODEX",
                "AUTH",
                "PI_CODING_AGENT_DIR",
            )
        )
    }
    base_env.update(
        PYTHONPATH=str(UP / "src"),
        PATH=str(Path(sys.executable).parent) + os.pathsep + os.environ["PATH"],
        LEGION_STATE_URL="",
        LEGION_HEALTH_INTERVAL="0",
        LEGION_RECONCILE_INTERVAL="0.2",
        LEGION_LOOP_INTERVAL="0.2",
        HEARTBEAT_INTERVAL="0.2",
        FLUSH_INTERVAL="0.2",
    )
    jobs = LocalJobsClient(root=folder / "workers", base_env=base_env)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    token = "private-controlled-local"
    app = create_app(store, token, clock=clock, secret_source={}, loop_interval=0)
    server = _Server(app, sock)
    await server.start()
    url = "http://127.0.0.1:" + str(sock.getsockname()[1])
    settings = Settings(public_url=url, token=token, secret_source={})
    print(
        "controller", url, "model", endpoint, "source", sha, "image", image, flush=True
    )
    client = httpx.AsyncClient(
        base_url=url, headers={"Authorization": "Bearer " + token}, timeout=30
    )
    started = time.monotonic()
    final_started = False
    payload = None
    try:
        response = await client.put(
            "/swarms/" + swarm.swarm, json=swarm.model_dump(mode="json")
        )
        print("apply", response.status_code, response.text[:300], flush=True)
        response.raise_for_status()
        while time.monotonic() - started < 300:
            await asyncio.to_thread(reconcile, store, jobs, clock(), settings)
            app.state.loops.tick()
            agents = store.list_agents(swarm.swarm)
            phases = {
                name: (store.get_loop_agent(name) or {}).get("final")
                for name in [a["name"] for a in agents]
            }
            logs = list((folder / "workers/logs").glob("*.log"))
            if (
                time.monotonic() - started > 20
                and logs
                and any("ValidationError" in p.read_text() for p in logs)
            ):
                raise RuntimeError("Worker rejected the controlled task config")
            if (
                not final_started
                and len(model.calls) >= 10
                and len(agents) == 4
                and all(a["hb_state"] == "idle" for a in agents)
                and next(
                    a["turns"] for a in agents if a["name"] == inputs["authors"][1]
                )
                >= 2
            ):
                first = store.get_loops(swarm.swarm)["agent"]["first_turn_at"]
                target = datetime.fromtimestamp(first + 7200, UTC)
                clock.extra += (target - clock()).total_seconds() + 0.001
                final_started = True
                print("advance final", target.isoformat(), flush=True)
                # A logical jump must not fabricate dead Workers. Wait for each actual
                # Worker heartbeat through the real HTTP API before ticking liveness again.
                deadline = time.monotonic() + 10
                while any(
                    (a.get("last_heartbeat") or 0) < target.timestamp()
                    for a in store.list_agents(swarm.swarm)
                ):
                    if time.monotonic() > deadline:
                        raise RuntimeError(
                            "Actual Worker heartbeat did not cross controlled clock boundary"
                        )
                    await asyncio.sleep(0.05)
            if (
                final_started
                and all(v in ("done", "skipped") for v in phases.values())
                and len(phases) == 4
            ):
                print("finished", phases, flush=True)
                break
            await asyncio.sleep(0.2)
        else:
            raise RuntimeError("native reference probe exceeded 300 seconds")
        if any(value != "done" for value in phases.values()):
            raise RuntimeError(
                "Normal native final was not completed by all four Workers: "
                + repr(phases)
            )
        evidence = {a["name"]: store.read_events(a["name"], 0, 10000) for a in agents}
        snapshot = (await client.get("/swarms/" + swarm.swarm)).json()
        loop = (await client.get("/swarms/" + swarm.swarm + "/loop")).json()
        repository = (
            folder
            / "workers/agents/_harbor/_worker/state/resources/local_repo/repo.git"
        )

        def git(*args):
            return subprocess.check_output(
                ["git", "--git-dir=" + str(repository), *args], text=True
            ).strip()

        head = git("rev-parse", "refs/heads/main")
        tree = git("rev-parse", "refs/heads/main^{tree}")
        final_tools = []
        peer_messages = []
        wake = []
        wire_actors = set()
        for call in model.calls:
            wire_actors.add(call["actor"])
            if call["request"]["messages"][-1]["role"] != "tool":
                continue
            content = call["request"]["messages"][-1]["content"]
            if call["final"]:
                lines = content.strip().splitlines()
                sync = json.loads(lines[0])
                final_tools.append(
                    {
                        "actor": call["actor"],
                        "sync": sync["ok"],
                        "sameHead": sync["head"] == head,
                        "stdout": "\n".join(lines[1:]) + "\n",
                    }
                )
            elif call["actor"] == inputs["authors"][1]:
                for line in content.splitlines():
                    try:
                        value = json.loads(line)
                    except ValueError:
                        continue
                    for message in value.get("messages", []):
                        row = {
                            "id": message["id"],
                            "author": message["sender"]["external_id"],
                            "text": message["body"],
                            "replyTo": message["reply_to"],
                        }
                        if row not in peer_messages:
                            peer_messages.append(row)
        for actor, rows in evidence.items():
            for row in rows:
                if row["type"] != "loop_prompt":
                    continue
                data = row["data"]["data"]
                if data.get("wake"):
                    wake.append(
                        {
                            "actor": actor,
                            "kind": data["kind"],
                            "round": data["round"],
                            "why": data["why"],
                            "counted": data["counted"],
                            "messages": data["message_ids"],
                        }
                    )
        if len(final_tools) != 4:
            raise RuntimeError("Four native final tool results are required")
        third = folder / "independent-workspace"
        subprocess.run(
            ["git", "clone", "--quiet", str(repository), str(third)],
            check=True,
            env={**os.environ, **BASE},
        )

        def build_run():
            built = subprocess.run(
                ["sh", "compile.sh"],
                cwd=third,
                capture_output=True,
                text=True,
                timeout=20,
            )
            executed = subprocess.run(
                [sys.executable, "-B", "executable"],
                cwd=third,
                capture_output=True,
                text=True,
                timeout=20,
            )
            return built, executed

        built, executed = build_run()
        (third / inputs["ablationPath"]).unlink()
        abuilt, aexecuted = build_run()
        interaction = {
            "members": sorted(wire_actors),
            "wake": wake,
            "peerMessages": peer_messages,
            "finals": sorted(final_tools, key=lambda row: row["actor"]),
            "finalStates": {actor: phases[actor] for actor in sorted(phases)},
        }
        delivery = {
            "tree": tree,
            "files": {
                file: git("show", "refs/heads/main:" + file) + "\n"
                for file in git(
                    "ls-tree", "-r", "--name-only", "refs/heads/main"
                ).splitlines()
            },
            "independentBuild": built.returncode,
            "independentExit": executed.returncode,
            "independentStdout": executed.stdout,
            "ablatedBuild": abuilt.returncode,
            "ablatedExit": aexecuted.returncode,
            "ablatedError": "ModuleNotFoundError"
            if "ModuleNotFoundError" in aexecuted.stderr
            else aexecuted.stderr,
        }
        payload = {
            "events": [
                {"key": "nativeInteraction", "value": interaction},
                {"key": "nativeDelivery", "value": delivery},
            ],
            "raw": {
                "source": "Actual Legion Controller -> LocalJobsClient -> Worker -> Harbor Docker Trial -> Pi 1.5.0 CLI -> controlled local SSE -> bash -> portable Legion tools -> Board UDS proxy / Git HTTP gateway",
                "workerEvents": evidence,
                "modelRequests": model.calls,
                "snapshot": snapshot,
                "loop": loop,
                "image": image,
                "sourceTask": manifest,
                "toolBundleSha256": bundle.sha256,
                "gitLog": git("log", "--format=fuller", "--stat", "refs/heads/main"),
                "substitutions": {
                    "compute": "local Docker rather than original Podman/HF allocation",
                    "model": "bounded controlled local SSE server returning input-authored bash actions, no paid inference",
                    "task": "owned arithmetic task fixture rather than ProgramBench dataset",
                    "clock": "real elapsed time through actual mention wake; only deadline then advanced to first_turn + 2h",
                    "resourceLimits": "2 CPU and 2GiB per Trial; agent timeout240s/maxTurns16/command timeout90s",
                },
                "softInstructionDeviations": [
                    "The controlled first patch is published before the later calc.py contribution exists, without a successful complete pre-publish build.",
                    "The local ablation executable imports loose values.py rather than creating the standalone bundle requested by original team.md. These are input-authored task deviations, not evidence that Legion enforces soft coding policy.",
                ],
                "ablatedStderr": aexecuted.stderr,
            },
        }

    finally:
        for job in list(jobs.procs):
            await asyncio.to_thread(jobs.cancel, job, namespace=swarm.namespace)
        await asyncio.to_thread(jobs.wait_all, 60)
        await client.aclose()
        await server.stop()
        store.close()
        model.shutdown()
        model.server_close()
        cleanup = {
            "workers": {p.worker_id: p.popen.poll() for p in jobs.procs.values()}
        }
        if any(value is None for value in cleanup["workers"].values()):
            raise RuntimeError("Native reference worker survived cleanup")
        if payload is not None:
            payload["raw"]["cleanup"] = cleanup
    return payload
