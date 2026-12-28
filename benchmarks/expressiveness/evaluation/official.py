"""One fresh process for the unmodified pinned ProgramBench evaluator."""
from __future__ import annotations

import json
import os
import sys
import time
import uuid
from pathlib import Path

from catalog import EVALUATOR_REVISION, TASKS, audit_results, checker_identity, expected_tests
from isolate import docker

packet = json.load(sys.stdin)
root = Path(packet["upstream"])
sys.path.insert(0, str(root / "src"))
# The caller supplies an isolated Docker command before upstream constants load.
if not os.environ.get("PROGRAMBENCH_DOCKER_EXECUTABLE"):
    raise ValueError("Missing evaluation deployment")
from programbench.eval.eval import Evaluator
from programbench.utils.blob_store import get_blob_dir
from programbench.utils.load_data import load_all_instances

task = packet["task"]
spec = TASKS[task]
catalog = expected_tests(root, task)
instance = next(row for row in load_all_instances(include_tests=True) if row["instance_id"] == spec["instance"])
image_name = "anyswarm-evaluation-cleanroom"
tag = uuid.uuid4().hex[:16]
Path(packet["output"], "owned-image-ref.txt").write_text(image_name + ":" + tag)
docker(["tag", packet["image"], image_name + ":" + tag])
started = time.monotonic()
try:
    result = Evaluator(
        tests_branches=list(catalog["branches"]),
        tests_by_branch={name: row["tests"] for name, row in catalog["branches"].items()},
        ignored_tests=catalog["ignored"], image_name=image_name, image_tag=tag,
        solution_branch="expressiveness-candidate", submission_archive=Path(packet["archive"]),
        blob_dir=get_blob_dir(spec["instance"]), remove_hashes=instance.get("eval_clean_hashes", []),
        instance_id=spec["instance"], docker_cpus=2, branch_workers=4, branch_retries=1,
    ).run()
    raw = result.model_dump(mode="json")
    Path(packet["output"], "evaluation-raw.json").write_text(json.dumps(raw, indent=2) + "\n")
    audited = audit_results(catalog, raw)
    from catalog import sha256
    audited.update(checker=checker_identity(), rawSha256=sha256(Path(packet["output"], "evaluation-raw.json").read_bytes()), executableSha256=result.executable_hash, errorCode=result.error_code,
                   branchErrors={name: [error.error_code for error in errors] for name, errors in result.test_branch_errors.items()},
                   elapsedSeconds=round(time.monotonic() - started, 3), evaluatorRevision=EVALUATOR_REVISION, branchWorkers=4, dockerCpus=2)
    print(json.dumps(audited))
finally:
    docker(["image", "rm", image_name + ":" + tag], check=False)
