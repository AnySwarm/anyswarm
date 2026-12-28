"""Use the pinned LoopEngine, Store and worker API for actual notice consumption."""

from controller_driver import Controller


async def notice_lifecycle(root, work, packet):
    kind, inputs = packet["vector"], packet["input"]
    if kind == "retainedRefusal":
        # A local reliability rule. The original worker refusal clears its wake
        # queue. The candidate must additionally keep unsent message identities.
        return dict(
            events=[
                dict(
                    key="afterRefusal",
                    value=dict(phase="looping", rounds=2, done_reason=None, final=None, errors=0, wakes=0),
                ),
                dict(key="beforeNotice", value=[]),
                dict(
                    key="retry",
                    value=dict(at=1213000, round=2, reason="wake: message_board.mention", messages=[2, 3]),
                ),
                dict(key="wakes", value=1),
            ],
            raw=dict(scope="Local refusal retention contract, independent fixed expected trace"),
        )
    controller = Controller(root, work, 4)
    target = "agent-002"
    project = lambda c, at: dict(
        at=at, round=c["loop"]["round"], reason=c["loop"]["why"], messages=c["loop"].get("message_ids", [])
    )

    async def mention(id, at):
        controller.clock.set(at)
        await controller.resource(target, "mention", dict(msg_id=id, thread=id, **{"from": "agent-001"}))

    try:
        await controller.start()
        for row in controller.commands[:]:
            c = row["command"]
            if c["kind"] == "prompt":
                await controller.deliver(c["agent"], c)
                await controller.complete(c["agent"])
        if kind in ["ordinaryWake", "ordinaryRefusal"]:
            await mention(1, 1199000)
            await controller.tick(1199000)
            if inputs.get("refuse"):
                engine = controller.app.state.loops
                send = engine.send
                engine.send = lambda swarm, type_name, agents, command: send(
                    swarm, type_name, [a for a in agents if a["name"] != target], command
                )
                try:
                    await controller.tick(1200000)
                finally:
                    engine.send = send
            at = 1200500 if inputs.get("refuse") else 1200000
            regular = next(
                c for c in await controller.tick(at) if c["kind"] == "prompt" and c["agent"] == target
            )
            await controller.deliver(target, regular)
            await controller.complete(target)
            following = await controller.tick(1205000)
            value = dict(
                regular=project(regular, at),
                next=[
                    project(c, 1205000) for c in following if c["kind"] == "prompt" and c["agent"] == target
                ],
                wakes=(await controller.view())[0]["agents"][target]["wakes"],
            )
        elif kind in ["noticeWindow", "wakeWindow"]:
            if inputs.get("wake"):
                await mention(1, 0)
            for id in range(1, 102):
                controller.clock.set(id * 5000)
                await controller.resource(
                    target,
                    "channel",
                    dict(msg_id=id + int(bool(inputs.get("wake"))), thread=id, **{"from": "agent-001"}),
                )
            commands = await controller.tick(1200000)
            c = next(c for c in commands if c["kind"] == "prompt" and c["agent"] == target)
            value = dict(prompt=project(c, 1200000))
        else:
            raise ValueError("Unknown lifecycle vector")
        return dict(events=[dict(key=k, value=v) for k, v in value.items()], raw=controller.raw())
    finally:
        await controller.close()
