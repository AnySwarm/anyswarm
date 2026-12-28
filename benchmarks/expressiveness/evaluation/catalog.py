"""Frozen inputs and small independent business checks for Expressiveness runs."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

EVALUATOR_REVISION = "895f65916bc5ba34a915d36da321fde0301125ad"
TEST_REVISION = "5954a1957b5e0d770ec2c5523506abd212806315"
TEST_REPOSITORY = "programbench/ProgramBench-Tests"

TASKS = {
    "pastel": {
        "instance": "sharkdp__pastel.b60e899",
        "source": "b60e89932629b2d162e1ff9f3976a5a0ef1e5db9",
        "image": "programbench/sharkdp_1776_pastel.b60e899",
        "digest": "sha256:e75597f4307bf02746598d2b7eb8ae136b9978f0c2551e04b065b14e9e5f9c4e",
        "branches": 11, "expected": 1256, "ignored": 142, "scored": 1114,
        "reference_hashes": ["858706582e9d30e509bca337e47257daac1c44cd1e0e1d4a422097d09bcca183"],
        "docs": ["README.md", "LICENSE-APACHE", "LICENSE-MIT", "doc"],
        "cases": [
            {"id": "format", "argv": ["format", "hex", "red"], "stdin": "", "stdout": "#ff0000\n", "exit": 0},
            {"id": "convert", "argv": ["format", "rgb", "#336699"], "stdin": "", "stdout": "rgb(51, 102, 153)\n", "exit": 0},
            {"id": "reject", "argv": ["color", "definitely-invalid-color"], "stdin": "", "reject": True},
        ],
    },
    "fd": {
        "instance": "sharkdp__fd.40d8eb3",
        "source": "40d8eb30bcade65942308262a1f41a1b7847a1fe",
        "image": "programbench/sharkdp_1776_fd.40d8eb3",
        "digest": "sha256:0d94bccdadf18d0f6145476a409ccdca3ec383935c0f3184e4bcee358bf943df",
        "branches": 10, "expected": 1405, "ignored": 170, "scored": 1235,
        "reference_hashes": ["ada69f5d0a8f9a7d67296bb9697e1802c9a8628d8bd44a84e777f6f954dc8c37"],
        "docs": ["README.md", "LICENSE-APACHE", "LICENSE-MIT", "doc"],
        "cases": [
            {"id": "filename", "argv": ["--color", "never", "--type", "f", "\\.py$", "."], "stdin": "", "stdout": "src/alpha.py\nsrc/deep/extra.py\n", "exit": 0, "normalize": "paths"},
            {"id": "depth", "argv": ["--color", "never", "--type", "f", "--max-depth", "1", "."], "stdin": "", "stdout": "root.txt\n", "exit": 0, "normalize": "paths"},
            {"id": "reject", "argv": ["[", "."], "stdin": "", "reject": True},
        ],
    },
    "pandoc": {
        "instance": "jgm__pandoc.5caad90",
        "source": "5caad90fc44669ced0abdd7a890108a995689a90",
        "image": "programbench/jgm_1776_pandoc.5caad90",
        "digest": "sha256:02add2de637e9b5f42ecb3600944a15f7a6311107a872f2a95b31eb97c279681",
        "branches": 2, "expected": 5467, "ignored": 253, "scored": 5214,
        "reference_hashes": ["115767f5a15bcaa3fd9b47773528eb9946089384848a32d9b94d5dc955b66401"],
        "docs": ["README.md", "COPYING.md", "COPYRIGHT", "MANUAL.txt"],
        "cases": [
            {"id": "heading", "argv": ["-f", "markdown", "-t", "html"], "stdin": "# Signal\n", "stdout": '<h1 id="signal">Signal</h1>\n', "exit": 0},
            {"id": "nested", "argv": ["-f", "markdown", "-t", "html"], "stdin": "**outer *inner* tail**\n", "stdout": "<p><strong>outer <em>inner</em> tail</strong></p>\n", "exit": 0},
            {"id": "link", "argv": ["-f", "markdown", "-t", "html"], "stdin": "[example](https://example.test/a)\n", "stdout": '<p><a href="https://example.test/a">example</a></p>\n', "exit": 0},
        ],
    },
}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def expected_tests(upstream: Path, task: str) -> dict:
    spec = TASKS[task]
    source = upstream / "src/programbench/data/tasks" / spec["instance"]
    raw = json.loads((source / "tests.json").read_text())
    branches = {name: value for name, value in raw["branches"].items() if not value.get("ignored")}
    expected = {f"{branch}/{name}" for branch, value in branches.items() for name in value.get("tests", [])}
    ignored = {f"{branch}/{test['name']}" for branch, value in branches.items() for test in value.get("ignored_tests", [])}
    scored = expected - ignored
    actual = (len(branches), len(expected), len(expected & ignored), len(scored))
    if actual != tuple(spec[key] for key in ("branches", "expected", "ignored", "scored")):
        raise ValueError("Frozen task denominator differs from the reviewed input")
    return {"branches": branches, "expected": expected, "ignored": ignored,
            "scored": scored, "testsSha256": sha256((source / "tests.json").read_bytes()),
            "taskSha256": sha256((source / "task.yaml").read_bytes())}


def audit_results(catalog: dict, result: dict) -> dict:
    counts: dict[str, int] = {}
    records: dict[str, list[dict]] = {}
    for row in result.get("test_results", []):
        name = row.get("branch", "") + "/" + row.get("name", "")
        records.setdefault(name, []).append(row)
    expected = catalog["scored"]
    missing = sorted(expected - records.keys())
    unexpected = sorted(records.keys() - catalog["expected"])
    duplicate = sorted(name for name, values in records.items() if len(values) != 1)
    for name in sorted(expected):
        status = records[name][0].get("status", "unknown") if name in records and len(records[name]) == 1 else "missing" if name not in records else "duplicate"
        counts[status] = counts.get(status, 0) + 1
    failures = []
    if missing: failures.append("MISSING_TESTS")
    if unexpected: failures.append("UNEXPECTED_TESTS")
    if duplicate: failures.append("DUPLICATE_TESTS")
    if set(result.get("test_branches", [])) != set(catalog["branches"]): failures.append("BRANCH_SET_MISMATCH")
    if result.get("error_code"): failures.append("EVALUATOR_ERROR")
    if result.get("test_branch_errors"): failures.append("BRANCH_ERRORS")
    if counts.get("system_error", 0) or counts.get("unknown", 0): failures.append("SYSTEM_ERRORS")
    if counts.get("not_run", 0): failures.append("NOT_RUN_TESTS")
    if counts.keys() - {"passed", "skipped", "failure", "error", "system_error", "not_run", "missing", "duplicate"}: failures.append("INVALID_STATUS")
    if len(result.get("test_branches", [])) != len(set(result.get("test_branches", []))): failures.append("DUPLICATE_BRANCHES")
    return {"denominator": len(expected), "passed": counts.get("passed", 0),
            "score": counts.get("passed", 0) / len(expected) if expected else 0,
            "counts": counts, "missing": missing, "unexpected": unexpected, "duplicate": duplicate,
            "ignored": len(catalog["expected"] & catalog["ignored"]), "failures": failures,
            "verified": not failures}


def checker_identity() -> dict[str, str]:
    """Content identities for the independently deployed verification code."""
    directory = Path(__file__).parent
    return {name: sha256((directory / name).read_bytes())
            for name in ("catalog.py", "deployment.py", "freeze.py", "isolate.py", "run.py", "official.py", "receipt.py")}


def input_identity(root: Path, task: str) -> dict:
    from programbench.utils.blob_store import get_blob_dir
    spec = TASKS[task]
    catalog = expected_tests(root, task)
    blobs = get_blob_dir(spec["instance"])
    if blobs is None or not str(blobs).endswith("/snapshots/" + TEST_REVISION + "/" + spec["instance"]):
        raise ValueError("The exact offline test snapshot is unavailable")
    inventory = {}
    for branch in catalog["branches"]:
        path = blobs / "tests" / (branch + ".tar.gz")
        if not path.is_file(): raise ValueError("Missing branch test archive")
        inventory[branch] = sha256(path.read_bytes())
    return {"task": task, "instance": spec["instance"], "source": spec["source"], "image": spec["digest"], "referenceExecutableSha256": spec["reference_hashes"][0],
            "evaluatorRevision": EVALUATOR_REVISION, "testRevision": TEST_REVISION,
            "testsSha256": catalog["testsSha256"], "taskSha256": catalog["taskSha256"],
            "branchArchives": inventory, "branches": len(catalog["branches"]),
            "expected": len(catalog["expected"]), "ignored": len(catalog["expected"] & catalog["ignored"]),
            "denominator": len(catalog["scored"])}
