"""Drive the pinned Legion Controller with its real API, Store and reconcile loop."""

from __future__ import annotations

import hashlib
import json
import random
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
from legion.controller.api import create_app
from legion.controller.jobs import FakeJobsClient
from legion.controller.reconcile import Settings, reconcile
from legion.controller.store import Store
from legion.harbor.spec import Spec, compile_spec
from legion.models import AgentHeartbeat, WorkerHeartbeat


class Clock:
    def __init__(self):
        self.origin = datetime(2026, 1, 1, tzinfo=UTC)
        self.value = self.origin

    def __call__(self):
        return self.value

    def set(self, milliseconds):
        self.value = self.origin + timedelta(milliseconds=milliseconds)


class Controller:
    def __init__(self, root: Path, work: Path, members=4):
        self.root, self.work = root, work
        self.clock = Clock()
        self.spec_file = root / "experiments/programbench/team.yaml"
        self.source = Spec.load(
            self.spec_file,
            env={"N": str(members), "SERVER_URL": "http://controller-model.invalid/v1"},
        )
        # No Harbor Trial executes in this component driver. The task manifest is the
        # upstream tests' zero-commit placeholder, and FakeJobs replaces external compute.
        self.spec = compile_spec(
            self.source,
            {"registry_commit": "0" * 40, "task": {"git_commit_id": "0" * 40}},
        )
        self.swarm = self.spec.swarm
        self.members = [f"agent-{i + 1:03d}" for i in range(members)]
        self.worker = f"{self.swarm}-agent-w0000"
        self.store = Store(work / "store")
        self.jobs = FakeJobsClient()
        self.settings = Settings(
            public_url="http://controller.invalid",
            token="controlled-test",
            secret_source={},
            rng=random.Random(0),
        )

        def listing(request):
            if request.url.path.endswith("/models"):
                return httpx.Response(
                    200,
                    json={
                        "object": "list",
                        "data": [
                            {
                                "id": self.source.model,
                                "object": "model",
                                "max_model_len": 32768,
                            }
                        ],
                    },
                )
            return httpx.Response(404)

        self.app = create_app(
            self.store,
            "controlled-test",
            clock=self.clock,
            secret_source={},
            loop_interval=0,
            inference_transport=httpx.MockTransport(listing),
        )
        self.http = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app),
            base_url="http://controller.invalid",
            headers={"Authorization": "Bearer controlled-test"},
        )
        self.commands = []
        self.event_packets = []
        self.states = {name: "idle" for name in self.members}
        self.turns = {name: 0 for name in self.members}

    async def start(self):
        response = await self.http.put(
            f"/swarms/{self.swarm}", json=self.spec.model_dump(mode="json")
        )
        if response.status_code != 200:
            raise RuntimeError(
                f"upstream apply {response.status_code}: {response.text}"
            )
        reconcile(self.store, self.jobs, self.clock(), self.settings)
        await self.poll()
        await self.heartbeat()
        await self.tick(
            round((self.clock() - self.clock.origin).total_seconds() * 1000)
        )
        return self

    async def heartbeat(self):
        packet = WorkerHeartbeat(
            worker=self.worker,
            deadline=self.clock() + timedelta(hours=24),
            agents=[
                AgentHeartbeat(
                    name=name,
                    state=state,
                    turn_id=f"turn-{self.turns[name]}" if state == "working" else None,
                )
                for name, state in self.states.items()
                if state != "absent"
            ],
        ).model_dump(mode="json")
        response = await self.http.post(
            f"/workers/{self.worker}/heartbeat", json=packet
        )
        if response.status_code != 200:
            raise RuntimeError(response.text)

    async def poll(self):
        response = await self.http.get(
            f"/workers/{self.worker}/commands", params={"wait": 0}
        )
        if response.status_code != 200:
            raise RuntimeError(response.text)
        commands = response.json()["commands"]
        for command in commands:
            self.commands.append(
                {
                    "at": round(
                        (self.clock() - self.clock.origin).total_seconds() * 1000
                    ),
                    "command": command,
                }
            )
        return commands

    async def custom(self, name, kinds):
        events = [
            {
                "type": kind,
                "ts": self.clock().isoformat(),
                "agent": name,
                "data": {"type": "custom", "customType": kind, "data": data},
            }
            for kind, data in kinds
        ]
        self.event_packets.extend(events)
        response = await self.http.post(
            f"/workers/{self.worker}/events",
            json={"worker": self.worker, "events": events},
        )
        if response.status_code != 200:
            raise RuntimeError(response.text)

    async def deliver(self, name, command):
        self.turns[name] += 1
        self.states[name] = "working"
        kinds = []
        if command.get("loop"):
            meta = command["loop"]
            kinds.append(
                (
                    "loop_prompt",
                    {"kind": meta["kind"], "round": meta["round"], "why": meta["why"]},
                )
            )
        kinds.append(("turn_started", {}))
        await self.custom(name, kinds)

    async def complete(self, name, status="completed"):
        await self.custom(name, [("turn_ended", {"status": status, "tool_calls": 1})])
        self.states[name] = "idle"

    async def tick(self, milliseconds, heartbeat=True):
        self.clock.set(milliseconds)
        if heartbeat:
            await self.heartbeat()
        self.app.state.loops.tick()
        return await self.poll()

    def prompt_rows(self):
        return [
            {
                "at": row["at"],
                "agent": row["command"]["agent"],
                "kind": row["command"]["loop"]["kind"],
                "round": row["command"]["loop"]["round"],
                "why": row["command"]["loop"]["why"],
            }
            for row in self.commands
            if row["command"]["kind"] == "prompt"
        ]

    def raw(self):
        return {
            "controller": "legion.controller.api.create_app + LoopEngine.tick + Store + reconcile",
            "specSha256": hashlib.sha256(self.spec_file.read_bytes()).hexdigest(),
            "members": self.members,
            "effectiveLoop": self.source.loop.model_dump(mode="json"),
            "commands": self.commands,
            "workerEvents": self.event_packets,
            "substitutions": {
                "compute": "upstream FakeJobsClient",
                "worker": "controlled heartbeat and custom events",
                "model": "GET /models only, no inference",
                "task": "upstream tests zero-commit manifest",
            },
        }

    async def close(self):
        await self.http.aclose()
        self.store.close()

    async def view(self):
        response = await self.http.get(f"/swarms/{self.swarm}/loop")
        body = response.json()
        fields = [
            "state",
            "reason",
            "rounds_total",
            "wakes_total",
            "final_sent",
            "final_done",
        ]
        return [
            {**{k: row.get(k) for k in fields}, "agents": row.get("per_agent", {})}
            for row in body
        ]

    def observed_prompts(self):
        rows = []
        for row in self.commands:
            command = row["command"]
            if command["kind"] not in ("prompt", "stop"):
                continue
            meta = command.get("loop") or {}
            rows.append(
                {
                    "at": row["at"],
                    "agent": command["agent"],
                    "kind": command["kind"],
                    "phase": meta.get(
                        "kind", "resume" if command["kind"] == "prompt" else "stop"
                    ),
                    "round": meta.get("round", 0),
                    "reason": meta.get("why", command.get("reason", "")),
                    "messages": meta.get("message_ids", []),
                }
            )
        return rows

    async def resource(self, name, kind, data):
        await self.custom(
            name,
            [("resource", {"resource": "message_board", "kind": kind, "data": data})],
        )
