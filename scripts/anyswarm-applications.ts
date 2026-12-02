import { existsSync } from 'node:fs';
import type { HarnessSession } from '../src/harness/project-harness.js';

export interface ApplicationObservation {
  session: HarnessSession;
  /** Disconnects the observer while the application retains background ownership. */
  close(): void | Promise<void>;
}
export interface ApplicationDescriptor {
  id: 'code' | 'autoresearch' | 'super';
  title: string;
  harness: string;
  lifetime: 'task' | 'interactive';
  available: boolean;
}
const applications = [
  { id: 'code', title: 'Code', lifetime: 'interactive' },
  { id: 'autoresearch', title: 'AutoResearch', lifetime: 'task' },
  { id: 'super', title: 'Personal', lifetime: 'interactive' },
] as const;

export function applicationDescriptors(): readonly ApplicationDescriptor[] {
  return applications.map(application => {
    const entry = new URL(`../examples/${application.id}/project.js`, import.meta.url);
    return { ...application, harness: entry.href, available: existsSync(entry) };
  });
}

export function findApplication(id: string): ApplicationDescriptor | undefined {
  return applicationDescriptors().find(application => application.id === id);
}

/** Personal owns the daemon. Its optional observer hook supplies the same public Session. */
export async function observeApplication(id: string, options: {
  cwd: string; configuration?: unknown; signal: AbortSignal;
}): Promise<ApplicationObservation | undefined> {
  if (id !== 'super') return;
  const application = findApplication(id);
  if (!application?.available) return;
  const module = await import(application.harness) as { observe?: (options: unknown) => Promise<ApplicationObservation> };
  return module.observe?.(options);
}
