import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CloseReceipt, FileTree } from '@anyswarm/core';

export type ReportCheck =
  | { status: 'not-run' | 'pending' | 'unverified'; reason: string }
  | { status: 'verified'; path: string; sha256: string; bytes: number };

/** A readable, newly written report is an export check, not a semantic review. */
export async function checkReportExport(receipt: CloseReceipt, agentId: string | undefined, initial: FileTree): Promise<ReportCheck> {
  if (!agentId) return { status: 'not-run', reason: 'SYNTHESIZER_NOT_STARTED' };
  const agent = receipt.agents.find(agent => agent.agentId === agentId);
  const directory = agent?.artifacts.find(path => path.endsWith(join('artifacts', 'files')));
  if (!directory) {
    const pending = !agent || agent.execution !== 'stopped' || agent.cleanup === 'pending' ||
      receipt.pending.some(entry => entry.kind === 'agent' && entry.id === agentId);
    return { status: pending ? 'pending' : 'unverified', reason: pending ? 'REPORT_EXPORT_PENDING' : 'REPORT_MISSING' };
  }
  const path = join(directory, 'report.md');
  try {
    const bytes = await readFile(path);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.trim()) return { status: 'unverified', reason: 'REPORT_EMPTY' };
    const before = initial['report.md'];
    if (before && bytes.equals(Buffer.from(before.data, before.encoding === 'base64' ? 'base64' : 'utf8'))) {
      return { status: 'unverified', reason: 'REPORT_UNCHANGED' };
    }
    return { status: 'verified', path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  } catch {
    return { status: 'unverified', reason: 'REPORT_UNREADABLE' };
  }
}
