import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { foregroundProgress } from '../scripts/anyswarm-progress.js';
import type { HarnessResult, HarnessSession } from '../src/harness/harness-session-types.js';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));

function completed(result: HarnessResult['result']): HarnessResult {
  return { runId: 'result-probe', harness: { id: 'output-probe', apiVersion: 1 },
    outcome: 'completed', reason: 'probe-completed', result, artifacts: [],
    cleanup: { status: 'complete' }, stopReason: null, failure: null, reportSaveFailure: null };
}

test('foreground completion renders strings and generic JSON once without interpreting terminal controls', async () => {
  const cases: Array<[HarnessResult['result'], string]> = [
    ['first\nsecond\tcolumn\r\nthird\u001b[31m\r\u200f', 'first\nsecond\tcolumn\nthird\\u001b[31m\\u000d\\u200f'],
    [{ business: 'business text' }, 'business text'],
    [{ business: { output: '# Heading\nTwo lines' }, runtimeId: 'runtime' }, '# Heading\nTwo lines'],
    [{ message: 'generic result', count: 2 }, '{\n  "message": "generic result",\n  "count": 2\n}'],
    [[1, false], '[\n  1,\n  false\n]'],
    [null, 'null'],
  ];
  for (const [value, expected] of cases) {
    const messages: string[] = [];
    const progress = foregroundProgress({} as HarnessSession, 'output-probe', '/tmp', '/tmp/runs', async message => { messages.push(message); });
    const result = completed(value);
    await Promise.all([progress.finish(result), progress.finish(result)]);
    assert.equal(messages.filter(message => message === 'Result').length, 1);
    assert.equal(messages[messages.indexOf('Result') + 1], expected);
    assert.equal(messages.filter(message => message.startsWith('Run completed')).length, 1);
    assert.ok(messages.includes('Cleanup  complete'));
  }
});

test('foreground result rendering retains pending cleanup and bounds only the terminal projection', async () => {
  const messages: string[] = [];
  const progress = foregroundProgress({} as HarnessSession, 'output-probe', '/tmp', '/tmp/runs', async message => { messages.push(message); });
  const text = '字'.repeat(30_000);
  const result: HarnessResult = { ...completed(text), outcome: 'failed', reason: 'business-failed',
    failure: { code: 'BUSINESS_FAILED', message: 'The check failed' },
    export: { status: 'pending' }, cleanup: { status: 'pending' }, reportPath: '/tmp/runs/result-probe/project-run.json' };
  await progress.finish(result);
  const output = messages[messages.indexOf('Result') + 1];
  assert.match(output, /Terminal result truncated/);
  assert.doesNotMatch(output, /\ufffd/);
  assert.ok(Buffer.byteLength(output) < 66_000);
  assert.equal(result.result, text);
  assert.ok(messages.includes('Run failed  business-failed (The check failed)'));
  assert.ok(messages.includes('Export  pending'));
  assert.ok(messages.includes('Cleanup  pending'));
  assert.ok(messages.includes('Run report  /tmp/runs/result-probe/project-run.json'));

  const unsaved: string[] = [];
  const missingReport = foregroundProgress({} as HarnessSession, 'output-probe', '/tmp', '/tmp/runs', async message => { unsaved.push(message); });
  await missingReport.finish({ ...completed(text), reportSaveFailure: {code: 'REPORT_SAVE_FAILED', message: 'Could not save the Run report'} });
  assert.match(unsaved[unsaved.indexOf('Result') + 1], /No saved Run report is available/);
  assert.doesNotMatch(unsaved[unsaved.indexOf('Result') + 1], /Read the full result in the Run report/);
});

test('real PTY, pipe JSON and saved report deliver the same final multiline business answer', {
  timeout: 20_000, skip: process.platform === 'win32' ? 'The CLI PTY probe requires POSIX.' : false,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-final-answer-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'input');
  await mkdir(input);
  await writeFile(join(input, 'README.md'), '# Test input\n');
  const answer = '# Hello from AnySwarm\nA second line\n\tIndented content';
  const harness = join(directory, 'harness.mjs');
  await writeFile(harness, `export default { id: 'terminal-answer', apiVersion: 1,
    async run(context) { context.markRunning(); return ${JSON.stringify({
      outcome: 'completed', reason: 'answer-returned', result: { business: { output: answer } },
      artifacts: [], cleanup: { status: 'complete' },
    })}; } };\n`);
  const args = [cli, '--harness', harness, '--cwd', input, '--prompt', 'Return the controlled answer'];
  const env = { ...process.env, ANYSWARM_CONFIG_DIR: join(directory, 'config'), NO_COLOR: '1' };
  const pipe = await execute(process.execPath, [...args, '--output-dir', join(directory, 'pipe')], { env, timeout: 10_000 });
  const record = JSON.parse(pipe.stdout);
  assert.equal(record.result.result.business.output, answer);
  assert.equal(JSON.parse(await readFile(record.result.reportPath, 'utf8')).result.business.output, answer);

  // This launches the real CLI attached to a kernel PTY. No isTTY monkeypatch,
  // Docker, executor or model endpoint is involved in this output-only Harness.
  const python = `import errno, os, pty, select, subprocess, sys, time
master, slave = pty.openpty()
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)
chunks = []
deadline = time.monotonic() + 12
try:
    while time.monotonic() < deadline:
        if not select.select([master], [], [], 0.1)[0]:
            continue
        try:
            chunk = os.read(master, 65536)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not chunk:
            break
        chunks.append(chunk)
    else:
        raise TimeoutError('CLI PTY did not finish')
    code = child.wait(timeout=2)
finally:
    os.close(master)
    if child.poll() is None:
        child.kill()
        child.wait()
sys.stdout.buffer.write(b''.join(chunks))
sys.exit(code)
`;
  const ptyRoot = join(directory, 'pty');
  const tty = await execute('python3', ['-c', python, process.execPath, ...args, '--output-dir', ptyRoot], { env, timeout: 15_000 });
  const output = tty.stdout.replace(/\r\n/g, '\n');
  assert.equal(output.split(answer).length - 1, 1, output);
  assert.match(output, /Run completed/);
  assert.match(output, /Cleanup  complete/);
  assert.doesNotMatch(output, /\\u000a/);
  const runs = await readdir(ptyRoot);
  assert.equal(runs.length, 1);
  const saved = JSON.parse(await readFile(join(ptyRoot, runs[0], 'project-run.json'), 'utf8'));
  assert.equal(saved.result.business.output, answer);
});
