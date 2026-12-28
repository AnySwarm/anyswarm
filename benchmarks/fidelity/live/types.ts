import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NativeSettings } from '@anyswarm/core/sessions';
import type { Deployment } from '../../expressiveness/runner.js';

export type Arm = 'B' | 'R' | 'G' | 'T' | 'S' | 'L' | 'A' | 'source-L' | 'source-A';
export type Options = Deployment & {
  id: Arm;
  directory: string;
  archiveSha256: string;
  image: string;
  backend: NativeSettings['backend'];
  durationMs: number;
  instructions?: string;
  templateDirectory?: string;
  promptDirectory?: string;
};
export function log(directory: string, name: string, data: unknown) {
  appendFileSync(join(directory, name + '.jsonl'), JSON.stringify(data) + '\n', { mode: 0o600 });
}
const matchedMinutes = 30;
export const windows = {
  B: 5,
  G: 15,
  T: 15,
  S: 15,
  R: 12,
  L: matchedMinutes,
  A: matchedMinutes,
  'source-L': matchedMinutes,
  'source-A': matchedMinutes,
} as const;
