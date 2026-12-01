export interface Finding {
  id: number;
  authorId: string;
  topic: string;
  summary: string;
  cites: number[];
}

export class FindingsBoard {
  private entries: Finding[] = [];

  publish(authorId: string, topic: string, summary: string, cites: number[] = []): Finding {
    for (const refId of cites) {
      if (!this.entries.some((e) => e.id === refId)) {
        throw Object.assign(new Error(`Referenced finding #${refId} does not exist`), {
          code: 'NOT_FOUND',
        });
      }
    }
    const entry: Finding = { id: this.entries.length + 1, authorId, topic, summary, cites };
    this.entries.push(entry);
    return entry;
  }

  search(query = ''): Finding[] {
    const q = query.trim().toLowerCase();
    return q
      ? this.entries.filter((e) => `${e.topic} ${e.summary}`.toLowerCase().includes(q))
      : [...this.entries];
  }

  exportState() {
    return { total: this.entries.length, entries: this.entries };
  }
}
