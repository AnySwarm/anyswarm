"""External stimulation of the real Team@4 controller, with raw upstream outputs."""

from __future__ import annotations

from pathlib import Path
import hashlib

from controller_driver import Controller


async def trajectory(controller, inputs):
    auto = inputs.get("deliver", True)
    start = inputs.get("startMs", 0)
    controller.clock.set(start)
    await controller.start()
    for row in controller.commands[:]:
        if row["command"]["kind"] == "prompt" and auto:
            await controller.deliver(row["command"]["agent"], row["command"])
    if "initialNudges" in inputs:
        controller.store.update_agent("agent-002", nudges=inputs["initialNudges"])
    observations = []
    first_prompts = {
        row["command"]["agent"]: row["command"]
        for row in controller.commands
        if row["command"]["kind"] == "prompt"
    }
    for event in inputs.get("events", []):
        at, kind, actor = event["at"], event["kind"], event.get("actor", "agent-002")
        controller.clock.set(at)
        if kind == "complete":
            await controller.complete(actor)
        elif kind == "completeAll":
            for name in controller.members:
                if controller.states[name] == "working":
                    await controller.complete(name)
        elif kind == "interrupted":
            await controller.custom(
                actor, [("turn_interrupted", {"reason": "timeout"})]
            )
            controller.states[actor] = "stuck"
        elif kind == "state":
            controller.states[actor] = event["state"]
        elif kind == "deferred":
            command = next(
                row["command"]
                for row in reversed(controller.commands)
                if row["command"]["kind"] == "prompt"
                and row["command"]["agent"] == actor
            )
            await controller.custom(
                actor,
                [
                    (
                        "prompt_deferred",
                        {
                            "reason": "draining",
                            "prompt_id": command["prompt_id"],
                            "loop": command["loop"],
                        },
                    )
                ],
            )
        elif kind == "oldComplete":
            await controller.custom(
                actor,
                [
                    (
                        "turn_ended",
                        {
                            "status": "completed",
                            "tool_calls": 1,
                            "prompt_id": first_prompts[actor]["prompt_id"],
                        },
                    )
                ],
            )
        elif kind == "board":
            await controller.resource(actor, event["type"], event["data"])
        elif kind == "deliver":
            for row in controller.commands[:]:
                command = row["command"]
                if (
                    command["kind"] == "prompt"
                    and command["agent"] == actor
                    and row["at"] == event["sentAt"]
                ):
                    await controller.deliver(actor, command)
        elif kind not in ("tick", "reconcile"):
            raise ValueError("Unknown external event " + kind)
        await controller.heartbeat()
        if kind == "reconcile":
            from legion.controller.reconcile import reconcile

            reconcile(
                controller.store,
                controller.jobs,
                controller.clock(),
                controller.settings,
            )
        controller.app.state.loops.tick()
        commands = await controller.poll()
        if auto:
            for command in commands:
                if command["kind"] == "prompt" and at not in inputs.get(
                    "suppressDeliveryAt", []
                ):
                    await controller.deliver(command["agent"], command)
        if event.get("observe"):
            observations.append(
                {
                    "at": at,
                    "prompts": controller.observed_prompts(),
                    "status": await controller.view(),
                }
            )
    return observations


async def run(root: Path, packet):
    inputs = packet["input"]
    controller = Controller(root, Path(packet["work"]), inputs.get("members", 4))
    try:
        observed = await trajectory(controller, inputs)
        events = [
            {"key": "trajectory", "value": observed},
            {"key": "membership", "value": controller.members},
        ]
        if inputs.get("deliveryTrace"):
            events.append(
                {
                    "key": "deliveryTrace",
                    "value": [
                        {
                            "actor": e["agent"],
                            "kind": e["type"],
                            "at": round(
                                (
                                    __import__("datetime").datetime.fromisoformat(
                                        e["ts"]
                                    )
                                    - controller.clock.origin
                                ).total_seconds()
                                * 1000
                            ),
                            "round": e["data"]["data"].get("round", 0),
                        }
                        for e in controller.event_packets
                        if e["type"]
                        in ("loop_prompt", "turn_started", "prompt_deferred")
                    ],
                }
            )
        return {"events": events, "raw": controller.raw()}
    finally:
        await controller.close()


def configuration(root):
    from legion.harbor.spec import Spec, compile_spec

    spec = Spec.load(root / "experiments/programbench/team.yaml", env={"N": "4"})
    compiled = compile_spec(
        spec, {"registry_commit": "0" * 40, "task": {"git_commit_id": "0" * 40}}
    )
    own = compiled.types["agent"]
    manifest = {
        "members": own.replicas,
        "tools": spec.tools,
        "first": own.loop.start_prompt or own.loop.prompt,
        "ordinary": own.loop.prompt,
        "recovery": own.resume_prompt,
        "final": own.loop.final.prompt,
        "turnTimeout": own.turn_timeout,
        "workDuration": own.loop.while_.until,
        "untilFrom": own.loop.while_.until_from,
        "finalTimeout": own.loop.final.timeout,
        "team": own.harbor.team,
        "rules": spec.resources["message_board"]["rules"],
    }
    return {
        "events": [{"key": "configuration", "value": manifest}],
        "raw": {
            "source": "Spec.load + compile_spec with original team.yaml and team.md",
            "specFileSha256": hashlib.sha256(
                (root / "experiments/programbench/team.yaml").read_bytes()
            ).hexdigest(),
            "taskManifest": "controlled zero-commit task; no Harbor Trial",
        },
    }


async def executor_rejection(root, work, inputs):
    """Reference worker refusal is its original prompt_deferred event, with no start event."""
    controller=Controller(root,work,4)
    try:
        await controller.start()
        async def deferred(command):
            await controller.custom(command['agent'], [('prompt_deferred',dict(reason='draining',prompt_id=command['prompt_id'],loop=command['loop']))])
        for row in controller.commands[:]:
            if row['command']['kind']=='prompt':await deferred(row['command'])
        observations=[]
        async def observe(at):
            state=(await controller.view())[0]
            observations.append(dict(at=at,rounds=state['rounds_total'],wakes=state['wakes_total'],finalSent=state['final_sent'],finalDone=state['final_done'],state=state['state']))
        async def accept(at,reject=False):
            commands=await controller.tick(at)
            for command in commands:
                if command['kind']=='prompt':
                    if reject and command['agent']=='agent-002':await deferred(command)
                    else:await controller.deliver(command['agent'],command)
            return commands
        await accept(600000);await observe(600000)
        controller.clock.set(660000)
        for name in controller.members:await controller.complete(name)
        await accept(660000)
        controller.clock.set(700000)
        await controller.resource('agent-002','mention',dict(msg_id=1,thread=1,**{'from':'agent-001'}))
        await accept(702000,True);await observe(702000)
        await accept(703000);await observe(703000)
        controller.clock.set(722000)
        await controller.resource('agent-002','mention',dict(msg_id=2,thread=1,**{'from':'agent-001'}))
        await accept(724000);await observe(724000)
        controller.clock.set(725000);await controller.complete('agent-002');await accept(725000)
        await accept(7799999);await observe(7799999)
        for name in controller.members:
            if controller.states[name]=='working':await controller.complete(name)
        await accept(7799999)
        await accept(7800000,True);await accept(7800001);await observe(7800001)
        controller.clock.set(7801000)
        for name in controller.members:
            if controller.states[name]=='working':await controller.complete(name)
        await accept(7801000);await observe(7801000)
        return dict(events=[dict(key='executorRejection',value=observations)],raw=controller.raw())
    finally:await controller.close()
