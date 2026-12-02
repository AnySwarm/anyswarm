import { existsSync } from 'node:fs';
import type { HarnessSession } from '../src/harness/project-harness.js';

export interface ApplicationObservation {
  session: HarnessSession;
  /** Local records owned by the observed application. */
  traceRoot?: string;
  /** Disconnects the observer while the application retains background ownership. */
  close(): void | Promise<void>;
}
export interface ApplicationDescriptor {
  id: string;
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

export const applicationAliases = applications.map(application => application.id);

export function preferredTerminalLifetime(id: string) {
  return findApplication(id)?.lifetime ?? (id === 'subagents' ? 'interactive' : undefined);
}
