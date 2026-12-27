#!/usr/bin/env python3
"""Offline, independent input preflight and source-candidate acceptance."""
from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

from catalog import EVALUATOR_REVISION, TEST_REPOSITORY, TEST_REVISION, TASKS, audit_results, checker_identity, expected_tests, input_identity, sha256
from freeze import freeze
from isolate import BuiltCandidate, check_case, docker, execute, image_exists
from receipt import FORMAT, recheck, seal


CHECKER = checker_identity()

def save(path: Path, value) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def upstream_root(path: Path) -> Path:
    root = path.resolve(strict=True)
    def git(*args):
        return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()
    if git("rev-parse", "HEAD") != EVALUATOR_REVISION or git("status", "--porcelain"):
        raise ValueError("Use the clean, pinned ProgramBench evaluator checkout")
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      PROGRAMBENCH_HF_REPO=TEST_REPOSITORY, PROGRAMBENCH_HF_REVISION=TEST_REVISION)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(root / "src"))
    return root


def task_inputs(root: Path, task: str) -> dict:
    identity = input_identity(root, task)
    actual = docker(["image", "inspect", TASKS[task]["image"] + ":task_cleanroom_v6", "--format={{.Id}}"]).stdout.decode().strip()
    if actual != identity["image"]: raise ValueError("Task image differs from the reviewed cleanroom")
    return identity


def preflight(root: Path, output: Path, tasks: list[str]) -> dict:
    results = []
    for task in tasks:
        info = task_inputs(root, task)
        cases = []
        label = "reference-" + uuid.uuid4().hex
        for case in TASKS[task]["cases"]:
            result = execute(TASKS[task]["digest"], "/workspace/executable", case["argv"], case["stdin"], label=label)
            cases.append({"id": case["id"], "observation": result, "passed": check_case(result, case)})
        info["businessReference"] = cases
        info["verified"] = all(case["passed"] for case in cases)
        results.append(info)
    report = {"kind": "input-preflight", "checker": CHECKER, "tasks": results, "verified": all(row["verified"] for row in results)}
    save(output / "preflight.json", report)
    return report


def harness_image(manifest: Path | None, task: str) -> dict:
    if manifest is None: return {"image": TASKS[task]["digest"], "supplemented": False}
    report = json.loads(manifest.read_text())
    if report.get("kind") != "evaluator-dependency-images": raise ValueError("Invalid evaluator image manifest")
    row = report["tasks"][task]
    if row["baseImage"] != TASKS[task]["digest"]: raise ValueError("Evaluator layer has a different base")
    inspected = json.loads(docker(["image", "inspect", row["image"]]).stdout)[0]
    if inspected["Id"] != row["image"] or inspected["Config"]["Labels"].get("org.anyswarm.harness.base") != row["baseImage"]:
        raise ValueError("Evaluator dependency layer identity differs")
    return {**row, "supplemented": True, "manifestSha256": sha256(manifest.read_bytes())}


def full_evaluation(root: Path, task: str, archive: Path, output: Path, label: str, harness: Path | None = None) -> dict:
    wrapper = output / "docker-private.py"
    options = ["--pull=never", "--network=none", "--memory=4g", "--pids-limit=512", "--security-opt=no-new-privileges", "--label", "anyswarm.evaluation=" + label]
    journal = output / "owned-docker.jsonl"
    owned_images = set()
    wrapper.write_text("#!" + sys.executable + "\nimport json,subprocess,sys\nargs=sys.argv[1:]\nwith open(" + repr(str(journal)) + ", 'a') as journal: journal.write(json.dumps(args)+chr(10))\nif args and args[0]=='run':\n    args[1:1]=" + repr(options) + "\nraise SystemExit(subprocess.run(['docker',*args]).returncode)\n")
    wrapper.chmod(0o700)
    env = {**os.environ, "PROGRAMBENCH_DOCKER_EXECUTABLE": str(wrapper), "PROGRAMBENCH_DOCKER_CPUS": "2", "PYTHONDONTWRITEBYTECODE": "1"}
    deployment = harness_image(harness, task)
    packet = {"upstream": str(root), "task": task, "archive": str(archive), "output": str(output), "image": deployment["image"]}
    fallback = {"verified": False, "denominator": TASKS[task]["scored"], "passed": 0, "score": 0,
                "failures": ["EVALUATOR_ERROR"], "errorCode": "evaluator_process_failed"}
    try:
        result = subprocess.run([sys.executable, str(Path(__file__).with_name("official.py"))],
                                input=json.dumps(packet).encode(), capture_output=True, env=env, timeout=7200)
        (output / "evaluator.stdout").write_bytes(result.stdout)
        (output / "evaluator.stderr").write_bytes(result.stderr)
        report = json.loads(result.stdout) if result.returncode == 0 else fallback
    except subprocess.TimeoutExpired as error:
        (output / "evaluator.stdout").write_bytes(error.stdout or b"")
        (output / "evaluator.stderr").write_bytes(error.stderr or b"")
        report = {**fallback, "errorCode": "evaluator_process_timeout"}
    finally:
        owned = docker(["ps", "-aq", "--filter", "label=anyswarm.evaluation=" + label]).stdout.decode().split()
        for container in owned: docker(["rm", "--force", container], check=False)
        for line in journal.read_text().splitlines() if journal.exists() else []:
            operation = json.loads(line)
            if operation and operation[0] == "commit" and operation[-1].startswith("programbench-compiled/"):
                owned_images.add(operation[-1])
                docker(["image", "rm", operation[-1]], check=False)
        alias = output / "owned-image-ref.txt"
        if alias.exists():
            owned_images.add(alias.read_text().strip())
            docker(["image", "rm", alias.read_text().strip()], check=False)
        proof = {"containersRemaining": docker(["ps", "-aq", "--filter", "label=anyswarm.evaluation=" + label]).stdout.decode().split(),
                 "imagesRemaining": [name for name in sorted(owned_images) if image_exists(name)]}
        save(output / "official-cleanup.json", proof)
    report["deployment"] = deployment
    report["dockerWrapperSha256"] = sha256(wrapper.read_bytes())
    report["cleanupRechecked"] = not proof["containersRemaining"] and not proof["imagesRemaining"]
    return report


def evaluate(root: Path, task: str, source: Path, output: Path, *, business_only: bool = False, harness: Path | None = None) -> dict:
    pins = task_inputs(root, task)
    archive = output / "submission.tar.gz"
    frozen = freeze(source, archive, task)
    save(output / "source-inventory.json", frozen)
    label = uuid.uuid4().hex
    business = []
    with BuiltCandidate(task, archive, output, label) as built:
        if built.report["built"]:
            for case in TASKS[task]["cases"]:
                observation = built.run(case["argv"], case["stdin"])
                business.append({"id": case["id"], "passed": check_case(observation, case), "observation": observation})
    build = built.report
    save(output / "business-records.json", business)
    official = None if business_only else full_evaluation(root, task, archive, output, label, harness)
    remaining = docker(["ps", "-aq", "--filter", "label=anyswarm.evaluation=" + label]).stdout.decode().split()
    build_cleanup = build["cleanup"]
    official_cleanup = json.loads((output / "official-cleanup.json").read_text()) if official is not None else {"containersRemaining": [], "imagesRemaining": []}
    containers_remaining = sorted(set(remaining + build_cleanup["containersRemaining"] + official_cleanup["containersRemaining"]))
    images_remaining = sorted(set(build_cleanup["imagesRemaining"] + official_cleanup["imagesRemaining"]))
    released = not containers_remaining and not images_remaining
    save(output / "cleanup.json", {"owner": label, "containersRemaining": containers_remaining,
                                   "imagesRemaining": images_remaining, "resourcesReleased": released})
    report = {"format": FORMAT, "kind": "candidate-evaluation", "checker": CHECKER, "task": task, "inputs": pins,
              "source": {key: value for key, value in frozen.items() if key != "inventory"},
              "businessBuild": build, "business": business,
              "businessPassed": build["built"] and len(business) == 3 and all(row["passed"] for row in business),
              "official": official, "resourcesReleased": released}
    report["verified"] = bool(report["businessPassed"] and released and (business_only or (official["verified"] and official["cleanupRechecked"])))
    save(output / "report.json", report)
    seal(output, report)
    return report


def probe(task: str, before: Path | None, after: Path, argv: list[str], stdin: str, output: Path) -> dict:
    label = uuid.uuid4().hex
    reference = execute(TASKS[task]["digest"], "/workspace/executable", argv, stdin, label=label)
    observations = {}
    for name, source in (("before", before), ("after", after)):
        if source is None:
            observations[name] = {"build": {"built": False, "reason": "snapshot unavailable"}, "matches": None}
            continue
        directory = output / name
        directory.mkdir(mode=0o700)
        archive = directory / "submission.tar.gz"
        frozen = freeze(source, archive, task)
        with BuiltCandidate(task, archive, directory, label + "-" + name) as candidate:
            observed = candidate.run(argv, stdin) if candidate.report["built"] else None
            matches = None if observed is None else all(observed.get(k) == reference.get(k) for k in ("exit", "stdoutBase64", "stderrBase64")) and not observed.get("timeout") and not observed.get("truncated") and not reference.get("timeout") and not reference.get("truncated")
        observations[name] = {"sourceSha256": frozen["sha256"], "build": candidate.report,
                              "observation": observed, "matches": matches}
    released = all(row["build"].get("resourcesReleased", False) for row in observations.values() if "resourcesReleased" in row["build"])
    report = {"kind": "adoption-probe", "checker": CHECKER, "task": task, "argv": argv, "stdinSha256": sha256(stdin.encode()),
              "reference": reference, **observations, "resourcesReleased": released,
              "verified": released and observations["before"]["matches"] is False and observations["after"]["matches"] is True}
    save(output / "probe.json", report)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("preflight", "evaluate", "smoke", "probe", "verify", "recheck"):
        sub = commands.add_parser(command)
        sub.add_argument("--output", type=Path, required=command != "verify")
        if command != "probe": sub.add_argument("--upstream", type=Path, required=True)
        if command in ("evaluate", "smoke"): sub.add_argument("--harness-images", type=Path)
        if command in ("evaluate", "probe", "recheck"): sub.add_argument("--task", choices=TASKS, required=True)
        if command in ("evaluate", "recheck"): sub.add_argument("--source", type=Path, required=True)
        if command == "evaluate":
            sub.add_argument("--business-only", action="store_true")
        if command == "probe":
            sub.add_argument("--before", type=Path)
            sub.add_argument("--after", type=Path, required=True)
            sub.add_argument("--argv-json", required=True)
            sub.add_argument("--stdin", default="")
        if command == "verify":
            sub.add_argument("--task", choices=TASKS, required=True)
            sub.add_argument("--result", type=Path, required=True)
            sub.add_argument("--receipt", type=Path)
    args = parser.parse_args()
    if args.command == "recheck":
        try:
            root = upstream_root(args.upstream)
            report = recheck(root, args.task, args.source, args.output.resolve(strict=True))
        except (OSError, ValueError, ImportError):
            report = {"kind": "receipt-recheck", "consistent": False, "businessPassed": False,
                      "businessCount": 0, "built": False, "verified": False, "executionFailure": False,
                      "inputFailure": True, "official": {"verified": False, "passed": 0, "total": TASKS[args.task]["scored"]},
                      "failures": ["PRECHECK_UNAVAILABLE"]}
    elif args.command == "verify":
        root = upstream_root(args.upstream)
        report = audit_results(expected_tests(root, args.task), json.loads(args.result.read_text()))
        report["kind"] = "score-audit"
        report["checker"] = CHECKER
        report["rawSha256"] = sha256(args.result.read_bytes())
        if args.receipt:
            receipt = json.loads(args.receipt.read_text())
            original = receipt.get("official", receipt)
            if not isinstance(original, dict) or original.get("rawSha256") != report["rawSha256"]:
                report["failures"].append("RAW_DIGEST_MISMATCH")
                report["verified"] = False
    else:
        output = args.output.resolve()
        output.mkdir(parents=True, exist_ok=False, mode=0o700)
        if args.command == "probe":
            argv = json.loads(args.argv_json)
            if not isinstance(argv, list): raise ValueError("Probe argv must be a JSON array")
            report = probe(args.task, args.before, args.after, argv, args.stdin, output)
        else:
            root = upstream_root(args.upstream)
            if args.command == "preflight": report = preflight(root, output, list(TASKS))
            elif args.command == "evaluate": report = evaluate(root, args.task, args.source, output, business_only=args.business_only, harness=args.harness_images)
            else:
                reports = []
                for task in TASKS:
                    source = output / (task + "-source")
                    source.mkdir()
                    (source / "compile.sh").write_text("#!/bin/sh\nset -eu\ncp stub.py executable\nchmod +x executable\n")
                    (source / "stub.py").write_text("#!/usr/bin/env python3\nimport sys\nif any(arg in ('--help', '-h', '--version', '-V') for arg in sys.argv[1:]):\n print('expressiveness evaluator smoke fixture 0.0.0'); sys.exit(0)\nprint('expressiveness-smoke-stub',file=sys.stderr)\nsys.exit(2)\n")
                    destination = output / task
                    destination.mkdir()
                    result = evaluate(root, task, source, destination, harness=args.harness_images)
                    reports.append({"task": task, "built": result["businessBuild"]["built"],
                                    "officialVerified": result["official"]["verified"],
                                    "passed": result["official"]["passed"], "denominator": result["official"]["denominator"],
                                    "knownFailureDetected": bool(result["business"]) and result["business"][0]["passed"] is False, "resourcesReleased": result["resourcesReleased"]})
                report = {"kind": "evaluator-smoke", "checker": CHECKER, "tasks": reports,
                          "verified": all(row["built"] and row["officialVerified"] and row["passed"] < row["denominator"] and row["knownFailureDetected"] and row["resourcesReleased"] for row in reports)}
                save(output / "smoke.json", report)
    print(json.dumps(report, ensure_ascii=False))
    success = report.get("consistent") if args.command == "recheck" else report.get("verified")
    raise SystemExit(0 if success else 1)


if __name__ == "__main__":
    main()
