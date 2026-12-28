import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { teamCandidate, teamChecksFor } from './teams.js';
import { expect, type Evidence } from './types.js';

const exec = promisify(execFile);

/** Run the candidate as a command with one input, never with access to the expectations or the evidence directory. */
export async function evaluateCommand(evidence: Evidence, image: string) {
  const candidate = teamCandidate(evidence);
  const checks = teamChecksFor(evidence);
  const directory = await mkdtemp(join(tmpdir(), 'team-report-'));
  let passed = 0;
  try {
    const file = join(directory, 'report.mjs');
    await writeFile(file, candidate, { mode: 0o444 });
    await chmod(file, 0o444);
    for (const { input, expected } of checks) {
      const name = 'anyswarm-report-' + randomUUID();
      const run = spawn('/usr/bin/docker', ['run', '--rm', '--pull=never', '--name', name,
        '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--user=1000:1000',
        '--memory=256m', '--pids-limit=64', '--cpus=1', '--entrypoint=/usr/bin/node', '-i',
        '--mount', 'type=bind,readonly,src=' + file + ',dst=/report.mjs', image, '/report.mjs'],
      { timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'] });
      const complete = new Promise<number | null>((resolve, reject) => {
        run.once('close', resolve);
        run.once('error', reject);
      });
      try {
        run.stdin.on('error', () => {});
        run.stdin.end(JSON.stringify(input) + '\n');
        let output = '';
        run.stdout.setEncoding('utf8');
        run.stdout.on('data', text => {
          if (output.length > 65536) run.kill();
          else output += text;
        });
        if (await complete === 0 && output.length <= 65536) {
          try { if (isDeepStrictEqual(JSON.parse(output), expected)) passed++; }
          catch { /* An invalid response is a failed check. */ }
        }
      } finally {
        const args = ['ps', '-aq', '--filter', 'name=^/' + name + '$'];
        const present = async () => (await exec('/usr/bin/docker', args, { timeout: 15000 })).stdout.trim();
        if (await present()) await exec('/usr/bin/docker', ['rm', '-f', name], { timeout: 15000 });
        expect(!await present(), 'Report checker cleanup missing');
      }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
  return { passed, total: checks.length };
}
