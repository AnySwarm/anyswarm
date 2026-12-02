import type { ServiceStatePresentation } from '../src/core/service-observation-types.js';
import type { HarnessSession } from '../src/harness/project-harness.js';
import { terminalText } from './anyswarm-tui-terminal.js';

type Descriptor = { runtimeId: string; name: string; supported: boolean };
type Snapshot = { status: 'available'; state: unknown; capturedAt: string; revision?: string; presentation?: ServiceStatePresentation }
  | { status: 'unsupported' | 'timeout' | 'error' | 'unavailable'; reason: string; capturedAt?: string };
type Observation = Descriptor & { snapshot?: Snapshot; previous?: Extract<Snapshot, {status:'available'}> };
interface Services {
  list(): Promise<readonly Descriptor[]>;
  read(runtimeId: string, name: string): Promise<Snapshot>;
}
function pointer(state: unknown, path: string): unknown {
  if (path === '') return state;
  if (!path.startsWith('/') || path.length > 2048) return undefined;
  let value = state;
  for (const encoded of path.slice(1).split('/')) {
    const key = encoded.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
const display = (value: unknown) => terminalText((typeof value === 'string' ? value : JSON.stringify(value) ?? 'unavailable').slice(0, 4096));

export function renderServiceState(state: unknown, presentation?: ServiceStatePresentation): string[] {
  if (!presentation || (!presentation.summary?.length && !presentation.tables?.length)) {
    return [display(state)];
  }
  const lines = (presentation.summary ?? []).slice(0, 32).map(field =>
    display(field.label) + '  ' + display(pointer(state, field.path)));
  for (const table of (presentation.tables ?? []).slice(0, 8)) {
    lines.push(display(table.title));
    const columns = table.columns.slice(0, 12);
    lines.push(columns.map(column => display(column.label)).join(' | '));
    const rows = pointer(state, table.path);
    if (Array.isArray(rows)) {
      lines.push(...rows.slice(0, 20).map(row => columns.map(column => display(pointer(row, column.path))).join(' | ')));
      if (rows.length > 20) lines.push('[Table preview truncated]');
    } else lines.push('Table data unavailable');
  }
  return lines;
}

export class TerminalServices {
  readonly entries = new Map<string, Observation>();
  error?: string;
  private timer?: ReturnType<typeof setInterval>;
  private reading = false;
  private closed = false;
  private readonly services?: Services;

  constructor(session: HarnessSession, private readonly changed: () => void) {
    this.services = (session as HarnessSession & { services?: Services }).services;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), 2000);
    this.timer.unref();
  }
  close() { this.closed = true; clearInterval(this.timer); }
  async refresh() {
    if (this.reading || this.closed) return;
    if (!this.services) { this.error = 'This Session does not support live Service reads.'; this.changed(); return; }
    this.reading = true;
    try {
      const descriptors = await this.bounded(this.services.list());
      if (this.closed) return;
      const keys = new Set(descriptors.slice(0, 64).map(item => JSON.stringify([item.runtimeId, item.name])));
      for (const key of this.entries.keys()) if (!keys.has(key)) this.entries.delete(key);
      // Each group has at most two reads. Controls use their own public Session path.
      for (let offset = 0; offset < Math.min(descriptors.length, 64); offset += 2) {
        await Promise.all(descriptors.slice(offset, offset + 2).map(async descriptor => {
          const key = JSON.stringify([descriptor.runtimeId, descriptor.name]);
          const entry = this.entries.get(key) ?? { ...descriptor };
          let snapshot: Snapshot;
          try { snapshot = descriptor.supported ? await this.bounded(this.services!.read(descriptor.runtimeId, descriptor.name))
            : { status: 'unsupported', reason: 'This Service does not provide live state.' }; }
          catch { snapshot = { status: 'timeout', reason: 'Service read failed or exceeded 8 seconds.' }; }
          if (this.closed) return;
          entry.snapshot = snapshot;
          if (snapshot.status === 'available') entry.previous = snapshot;
          this.entries.set(key, entry);
          this.changed();
        }));
        if (this.closed) return;
      }
      this.error = undefined;
    } catch { this.error = 'Service discovery failed or exceeded 8 seconds. Press r to retry.'; }
    finally { this.reading = false; if (!this.closed) this.changed(); }
  }
  private async bounded<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 8000); })]); }
    finally { clearTimeout(timer); }
  }
  render(): string[] {
    const lines = ['Live Services · refresh every 2 seconds · r refreshes', ...(this.error ? [this.error] : [])];
    if (!this.entries.size) lines.push('No live Services registered.');
    for (const entry of this.entries.values()) {
      lines.push(entry.name + ' · Runtime ' + entry.runtimeId);
      const snapshot = entry.snapshot;
      if (snapshot && snapshot.status !== 'available') lines.push(snapshot.status + ' · ' + snapshot.reason);
      const available = snapshot?.status === 'available' ? snapshot : entry.previous;
      lines.push('Last collected  ' + (available?.capturedAt ?? snapshot?.capturedAt ?? 'never'));
      if (available) {
        if (available.revision) lines.push('Revision  ' + available.revision);
        lines.push(...renderServiceState(available.state, available.presentation));
      }
    }
    return lines;
  }
}
