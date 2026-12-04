import type { FileTree } from '@anyswarm/core';

export interface SourceReference {
  path: string;
  startLine: number;
  endLine: number;
  excerpt: string;
}

export interface Finding {
  id: number;
  authorId: string;
  round: 'research' | 'review';
  topic: string;
  summary: string;
  evidence: SourceReference[];
  cites: number[];
}

function reject(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

/** Checks locations and exact excerpts, not whether they support a conclusion. */
export function verifySourceReference(files: FileTree, reference: SourceReference): SourceReference {
  const { path, startLine, endLine, excerpt } = reference;
  if (typeof path !== 'string' || !path || /[\\\0]/.test(path) || /^[A-Za-z]:/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..') || !Object.hasOwn(files, path)) {
    reject('INVALID_EVIDENCE', 'Evidence must name a relative file in this Run\'s input snapshot');
  }
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine ||
      endLine - startLine >= 40 || typeof excerpt !== 'string' || !excerpt.trim() || Buffer.byteLength(excerpt) > 4096) {
    reject('INVALID_EVIDENCE', 'Evidence requires 1–40 source lines and an exact, nonblank excerpt of at most 4096 bytes');
  }
  const entry = files[path];
  let text: string;
  try {
    const bytes = Buffer.from(entry.data, entry.encoding === 'base64' ? 'base64' : 'utf8');
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replaceAll('\r\n', '\n');
  } catch {
    reject('INVALID_EVIDENCE', 'Evidence must refer to a UTF-8 source file');
  }
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const normalized = excerpt.replaceAll('\r\n', '\n');
  if (endLine > lines.length || normalized !== lines.slice(startLine - 1, endLine).join('\n')) {
    reject('INVALID_EVIDENCE', 'The line range and excerpt do not match the captured source');
  }
  return { path, startLine, endLine, excerpt: normalized };
}

export class FindingsBoard {
  private entries: Finding[] = [];
  private researchers: string[] = [];
  private round: 'waiting' | 'research' | 'review' | 'closed' = 'waiting';

  constructor(private readonly files: FileTree) {}

  beginResearch(researchers: readonly string[]) {
    if (this.round !== 'waiting' || researchers.length < 2 || new Set(researchers).size !== researchers.length ||
        researchers.some(id => typeof id !== 'string' || !id)) {
      reject('INVALID_ROUND', 'Start one research round with distinct researcher identities');
    }
    this.researchers = [...researchers];
    this.round = 'research';
  }

  beginReview() {
    if (this.round !== 'research') reject('INVALID_ROUND', 'The review round must follow research');
    this.requireContributions('research');
    this.round = 'review';
  }

  finishReview() {
    if (this.round !== 'review') reject('INVALID_ROUND', 'Finish the review round before synthesis');
    this.requireContributions('review');
    this.round = 'closed';
  }

  private requireContributions(round: 'research' | 'review') {
    const missing = this.researchers.filter(id => !this.entries.some(entry => entry.authorId === id && entry.round === round));
    if (missing.length) reject(round === 'research' ? 'RESEARCH_INCOMPLETE' : 'REVIEW_INCOMPLETE',
      `Missing ${round} contribution from ${missing.join(', ')}`);
  }

  publish(authorId: string, topic: string, summary: string, evidence: readonly SourceReference[], cites: readonly number[] = []): Finding {
    if (this.round !== 'research' && this.round !== 'review') reject('BOARD_CLOSED', 'The Board is not accepting publications');
    if (!this.researchers.includes(authorId)) reject('NOT_RESEARCHER', 'Only this Run\'s researchers may publish');
    if (typeof topic !== 'string' || !topic.trim() || topic.length > 120 ||
        typeof summary !== 'string' || !summary.trim() || summary.length > 2000) {
      reject('INVALID_FINDING', 'Provide a topic and a concise summary');
    }
    if (!Array.isArray(evidence) || evidence.length < 1 || evidence.length > 8) {
      reject('INVALID_EVIDENCE', 'Each finding needs 1–8 source references');
    }
    const checked = evidence.map(reference => verifySourceReference(this.files, reference));
    if (!Array.isArray(cites) || cites.length > 8 || new Set(cites).size !== cites.length) {
      reject('NOT_FOUND', 'Citations must name at most eight distinct existing findings');
    }
    const cited = cites.map(id => {
      const entry = this.entries.find(entry => entry.id === id);
      if (!entry) reject('NOT_FOUND', `Referenced finding #${id} does not exist`);
      return entry;
    });
    if (this.round === 'review' && !cited.some(entry => entry.authorId !== authorId && entry.round === 'research')) {
      reject('REVIEW_REQUIRED', 'A review must cite another researcher\'s first-round finding');
    }
    const entry: Finding = { id: this.entries.length + 1, authorId, round: this.round, topic, summary,
      evidence: checked, cites: [...cites] };
    this.entries.push(entry);
    return structuredClone(entry);
  }

  search(query = ''): Finding[] {
    const q = query.trim().toLowerCase();
    return structuredClone(q ? this.entries.filter(entry => `${entry.topic} ${entry.summary}`.toLowerCase().includes(q)) : this.entries);
  }

  contributions() {
    return this.researchers.map(authorId => ({ authorId,
      research: this.entries.filter(entry => entry.authorId === authorId && entry.round === 'research').length,
      review: this.entries.filter(entry => entry.authorId === authorId && entry.round === 'review').length,
    }));
  }

  exportState() {
    return { round: this.round, total: this.entries.length, contributions: this.contributions(), entries: this.search() };
  }
}
