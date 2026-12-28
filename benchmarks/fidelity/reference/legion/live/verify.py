#!/usr/bin/env python3
"""Read a controlled rehearsal's sealed observations, optionally rebuild in Docker."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path


def verify(work: Path, rebuild: bool = False):
    if not __debug__:
        raise RuntimeError("Run this evidence verifier without Python -O")
    result = json.loads((work / "run.json").read_text())
    if result["mode"] != "rehearse":
        raise ValueError(
            "Controlled rehearsal verifier cannot certify model task quality"
        )
    assert not result.get("failure"), result.get("failure")
    assert result["completion"] == "source_final_settled"
    loop = result["loop"][0]
    assert loop["final_done"] == 4 and loop["final_sent"] == 4
    assert loop["wakes_total"] == 1 and loop["rounds_total"] == 4
    head = result["gitBeforeCleanup"]["head"]
    actors = [f"agent-{n:03d}" for n in range(1, 5)]
    evidence = {}
    for actor in actors:
        events = result["lastWorkerEvents"][actor]
        prompts = [e["data"]["data"] for e in events if e["type"] == "loop_prompt"]
        finals = [p for p in prompts if p["kind"] == "final"]
        assert len(finals) == 1
        messages = [e["data"].get("message", {}) for e in events]
        final_output = [
            m
            for m in messages
            if m.get("role") == "toolResult"
            and any(
                head in c.get("text", "") and c.get("text", "").endswith("\n12\n")
                for c in m.get("content", [])
            )
        ]
        assert len(final_output) == 1 and not final_output[0]["isError"], actor
        evidence[actor] = {
            "finalPromptId": finals[0]["prompt_id"],
            "head": head,
            "output": 12,
        }
    wakes = [
        e["data"]["data"]
        for e in result["lastWorkerEvents"]["agent-002"]
        if e["type"] == "loop_prompt" and e["data"]["data"].get("wake")
    ]
    assert len(wakes) == 1 and wakes[0]["why"] == "wake: message_board.mention"
    assert wakes[0]["message_ids"] == [1]
    assert "agent-001 <agent-001@legion.invalid>" in result["gitBeforeCleanup"]["log"]
    assert "agent-002 <agent-002@legion.invalid>" in result["gitBeforeCleanup"]["log"]
    assert all(code is not None for code in result["cleanup"]["workers"].values())
    if "docker" in result["cleanup"]:
        assert result["cleanup"]["docker"]["remaining"] == {
            "containers": [],
            "networks": [],
        }
        main = [
            row
            for row in result["dockerBeforeCleanup"]["containers"]
            if row["name"].endswith("-main-1")
        ]
        assert len(main) == 4
        for row in main:
            assert row["user"] not in ("", "root", "0") and not row["privileged"]
            assert row["capDrop"] == ["ALL"] and row["pidsLimit"] == 512
            assert row["securityOpt"] == ["no-new-privileges:true"]
            assert all(
                m["Destination"] == "/run/legion-board.sock" and not m["RW"]
                for m in row["mounts"]
            )
    requests = sorted((work / "wire").glob("*.request.json"))
    assert len(requests) == len(result["wireCalls"]) and requests
    for path, call in zip(requests, result["wireCalls"], strict=True):
        assert hashlib.sha256(path.read_bytes()).hexdigest() == call["requestSha256"]
        assert (
            path.name == f"{call['sequence']:05d}.request.json"
            and call["status"] == 200
        )
        request = json.loads(path.read_text())
        assert request["model"] == "gpt-6.1-sol"
        assert request["reasoning"]["effort"] == "medium"
    for name in ("final.bundle", "final-source.tar"):
        assert (
            hashlib.sha256((work / name).read_bytes()).hexdigest()
            == result["gitBeforeCleanup"][name + "Sha256"]
        )
    report = {
        "controlledOnly": True,
        "nativeClients": 4,
        "originalMentionWake": wakes[0],
        "finalBuilds": evidence,
        "requests": len(result["wireCalls"]),
        "cleanup": result["cleanup"],
    }
    if rebuild:
        # Untrusted generated source never executes on the developer host.
        name = "l-live-rebuild-" + hashlib.sha256(str(work).encode()).hexdigest()[:12]
        command = [
            "docker",
            "run",
            "--rm",
            "--name",
            name,
            "--network",
            "none",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--pids-limit",
            "128",
            "--memory",
            "512m",
            "--cpus",
            "1",
            "--tmpfs",
            "/tmp:rw,exec,nosuid,nodev,size=64m",
            "--mount",
            f"type=bind,source={work / 'final-source.tar'},target=/input/source.tar,readonly",
            "--entrypoint",
            "sh",
            result["preflight"]["image"]["id"],
            "-c",
            'set -eu; mkdir /tmp/build; cd /tmp/build; tar -xf /input/source.tar; sh compile.sh; ./executable; printf "VALUE = 8\n" > probe_value.py; ./executable',
        ]
        try:
            probe = subprocess.run(
                command, capture_output=True, text=True, timeout=60, check=True
            )
            assert probe.stdout.splitlines() == ["12", "13"], probe.stdout
            report["independentBuild"] = {
                "output": 12,
                "peerMutationOutput": 13,
                "container": name,
            }
        finally:
            subprocess.run(
                ["docker", "rm", "-f", name],
                check=False,
                capture_output=True,
                timeout=30,
            )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    parser.add_argument("--rebuild", action="store_true")
    args = parser.parse_args()
    print(json.dumps(verify(args.work.resolve(), args.rebuild), indent=2))


if __name__ == "__main__":
    main()
