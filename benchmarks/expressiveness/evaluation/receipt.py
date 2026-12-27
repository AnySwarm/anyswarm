"""Offline rechecking of sealed originals; never executes candidate programs."""
from __future__ import annotations
import base64
import json
import re
import stat
import tempfile
from pathlib import Path

from catalog import TASKS, audit_results, checker_identity, expected_tests, input_identity, sha256
from freeze import freeze
from isolate import check_case

FORMAT = 2
REQUIRED = {'report.json', 'source-inventory.json', 'submission.tar.gz', 'business-records.json', 'cleanup.json'}
OPTIONAL = {'business-build.stdout', 'business-build.stderr', 'evaluator.stdout', 'evaluator.stderr', 'evaluation-raw.json', 'official-cleanup.json'}


class Inconsistent(ValueError):
    pass


def read(path: Path) -> bytes:
    info = path.lstat()
    if info.st_size > 256 * 1024 * 1024: raise Inconsistent('EVIDENCE_TOO_LARGE')
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1: raise Inconsistent('NONREGULAR_EVIDENCE')
    return path.read_bytes()


def load(path: Path):
    return json.loads(read(path), parse_constant=lambda _: (_ for _ in ()).throw(Inconsistent('NONFINITE_JSON')))


def fixture_identity(task: str) -> str:
    return sha256(json.dumps(TASKS[task]['cases'], sort_keys=True, separators=(',', ':')).encode())


def seal(output: Path, report: dict) -> None:
    """Write once, after all original observations and their report exist."""
    identity = checker_identity()
    if report['checker'] != identity: raise Inconsistent('CHECKER_CHANGED_DURING_EVALUATION')
    if report['official'] and report['official'].get('checker', identity) != identity:
        raise Inconsistent('CHECKER_CHANGED_DURING_EVALUATION')
    snapshot = output / 'checker'
    snapshot.mkdir(mode=0o700)
    for name in identity:
        (snapshot / name).write_bytes(Path(__file__).with_name(name).read_bytes())
    artifacts = {name: sha256(read(output / name)) for name in sorted(REQUIRED | OPTIONAL) if (output / name).exists()}
    if not REQUIRED <= artifacts.keys(): raise Inconsistent('INCOMPLETE_ORIGINAL')
    original = {'kind': 'evaluation-original', 'format': FORMAT, 'task': report['task'],
                'checker': identity, 'fixturesSha256': fixture_identity(report['task']), 'artifacts': artifacts}
    with (output / 'receipt-integrity.json').open('x') as stream:
        stream.write(json.dumps(original, indent=2) + '\n')


def recheck(root: Path, task: str, source: Path, output: Path) -> dict:
    result = {'kind': 'receipt-recheck', 'consistent': False, 'businessPassed': False,
              'businessCount': 0, 'built': False,
              'official': {'verified': False, 'passed': 0, 'total': TASKS[task]['scored']},
              'verified': False, 'executionFailure': False, 'failures': []}
    try:
        original_path = output / 'receipt-integrity.json'
        if not original_path.exists(): raise Inconsistent('LEGACY_OR_INCOMPLETE_RECEIPT')
        original = load(original_path)
        if original.get('kind') != 'evaluation-original' or original.get('format') != FORMAT or original.get('task') != task:
            raise Inconsistent('ORIGINAL_IDENTITY_MISMATCH')
        artifacts = original['artifacts']
        if not REQUIRED <= artifacts.keys() or artifacts.keys() - (REQUIRED | OPTIONAL): raise Inconsistent('ARTIFACT_ROSTER_MISMATCH')
        for name in REQUIRED | OPTIONAL:
            path = output / name
            if path.exists() != (name in artifacts): raise Inconsistent('ARTIFACT_ROSTER_MISMATCH')
            if name in artifacts and sha256(read(path)) != artifacts[name]: raise Inconsistent('ORIGINAL_DIGEST_MISMATCH:' + name)
        report = load(output / 'report.json')
        if report.get('kind') != 'candidate-evaluation' or report.get('format') != FORMAT or report.get('task') != task:
            raise Inconsistent('REPORT_IDENTITY_MISMATCH')
        names = set(checker_identity())
        if set(original['checker']) != names or report['checker'] != original['checker']:
            raise Inconsistent('CHECKER_ROSTER_MISMATCH')
        snapshot = output / 'checker'
        if snapshot.is_symlink() or {path.name for path in snapshot.iterdir()} != names:
            raise Inconsistent('CHECKER_SNAPSHOT_MISMATCH')
        for name, digest in original['checker'].items():
            if sha256(read(snapshot / name)) != digest: raise Inconsistent('CHECKER_SNAPSHOT_MISMATCH')
        # A historical snapshot stays attributable, but cannot silently inherit new semantics.
        if original['checker'] != checker_identity(): raise Inconsistent('CHECKER_VERSION_MISMATCH')
        if original['fixturesSha256'] != fixture_identity(task): raise Inconsistent('FIXTURE_IDENTITY_MISMATCH')
        if report['inputs'] != input_identity(root, task): raise Inconsistent('TASK_INPUT_IDENTITY_MISMATCH')
        with tempfile.TemporaryDirectory(prefix='anyswarm-recheck-') as directory:
            frozen = freeze(source, Path(directory) / 'source.tar.gz', task)
        if frozen != load(output / 'source-inventory.json') or {k: v for k, v in frozen.items() if k != 'inventory'} != report['source']:
            raise Inconsistent('SOURCE_IDENTITY_MISMATCH')
        if frozen['sha256'] != sha256(read(output / 'submission.tar.gz')): raise Inconsistent('ARCHIVE_IDENTITY_MISMATCH')
        build = report['businessBuild']
        if type(build['built']) is not bool or type(build['resourcesReleased']) is not bool:
            raise Inconsistent('INVALID_BUILD_RECORD')
        result['built'] = build['built']
        for stream in ('stdout', 'stderr'):
            if stream + 'Sha256' in build and build[stream + 'Sha256'] != artifacts.get('business-build.' + stream):
                raise Inconsistent('BUILD_LOG_MISMATCH')
        if build['built'] and (not re.fullmatch('[0-9a-f]{64}', build.get('executableSha256', '')) or build['executableSha256'] in TASKS[task]['reference_hashes']):
            raise Inconsistent('INVALID_EXECUTABLE_IDENTITY')
        business = load(output / 'business-records.json')
        if business != report['business'] or len(business) != (3 if build['built'] else 0):
            raise Inconsistent('BUSINESS_ROSTER_MISMATCH')
        for record, case in zip(business, TASKS[task]['cases']):
            observation = record['observation']
            if record['id'] != case['id'] or set(observation) != {'exit', 'timeout', 'truncated', 'stdoutBase64', 'stderrBase64'}:
                raise Inconsistent('INVALID_BUSINESS_OBSERVATION')
            if type(observation['exit']) is not int or type(observation['timeout']) is not bool or type(observation['truncated']) is not bool:
                raise Inconsistent('INVALID_BUSINESS_OBSERVATION')
            for name in ('stdoutBase64', 'stderrBase64'):
                if len(base64.b64decode(observation[name], validate=True)) > 65536: raise Inconsistent('INVALID_BUSINESS_OBSERVATION')
            if type(record['passed']) is not bool or record['passed'] != check_case(observation, case):
                raise Inconsistent('BUSINESS_DECISION_MISMATCH')
        business_passed = build['built'] and len(business) == 3 and all(row['passed'] for row in business)
        if report['businessPassed'] is not business_passed: raise Inconsistent('BUSINESS_DECISION_MISMATCH')
        cleanup = load(output / 'cleanup.json')
        if set(cleanup) != {'owner', 'containersRemaining', 'resourcesReleased'} or not isinstance(cleanup['owner'], str) or not isinstance(cleanup['containersRemaining'], list):
            raise Inconsistent('INVALID_CLEANUP_RECORD')
        released = not cleanup['containersRemaining']
        if cleanup['resourcesReleased'] is not released or report['resourcesReleased'] is not released or (released and not build['resourcesReleased']):
            raise Inconsistent('CLEANUP_DECISION_MISMATCH')
        official = report['official']
        audit = None
        if official is not None:
            if type(official.get('verified')) is not bool or type(official.get('passed')) is not int or type(official.get('denominator')) is not int:
                raise Inconsistent('INVALID_OFFICIAL_SCORE')
            if 'evaluation-raw.json' in artifacts:
                audit = audit_results(expected_tests(root, task), load(output / 'evaluation-raw.json'))
                if any(official.get(name) != value for name, value in audit.items()): raise Inconsistent('OFFICIAL_SCORE_MISMATCH')
                if official.get('rawSha256') != artifacts['evaluation-raw.json']: raise Inconsistent('OFFICIAL_RAW_DIGEST_MISMATCH')
            elif (official.get('verified') is not False or not official.get('errorCode') or
                  official.get('passed') != 0 or official.get('score') != 0 or
                  official.get('denominator') != len(expected_tests(root, task)['scored'])):
                raise Inconsistent('MISSING_OFFICIAL_RESULTS')
            if official.get('checker', original['checker']) != original['checker']: raise Inconsistent('OFFICIAL_CHECKER_MISMATCH')
            if official.get('cleanupRechecked') is not True: raise Inconsistent('OFFICIAL_CLEANUP_MISMATCH')
            if 'official-cleanup.json' in artifacts:
                proof = load(output / 'official-cleanup.json')
                if proof.get('containersRemaining') or proof.get('imagesRemaining'): raise Inconsistent('OFFICIAL_CLEANUP_MISMATCH')
            result['official'] = {'verified': bool(official['verified']), 'passed': official['passed'], 'total': official['denominator']}
        verified = bool(business_passed and released and (official is None or official['verified']))
        if report['verified'] is not verified: raise Inconsistent('FINAL_DECISION_MISMATCH')
        result.update(consistent=True, businessPassed=business_passed, businessCount=len(business), verified=verified,
                      executionFailure=not build['built'] or not released or bool(official and not official.get('verified')),
                      originalSha256=sha256(read(original_path)), checker=original['checker'])
    except (Inconsistent, OSError, ValueError, TypeError, KeyError, ImportError) as error:
        result['failures'] = [str(error) if isinstance(error, Inconsistent) else 'INCOMPLETE_OR_INVALID_RECEIPT']
    return result
