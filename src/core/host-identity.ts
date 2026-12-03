import { execFileSync } from 'node:child_process';

let bootSession: string | undefined;

/** Cache only a verified UUID: a running Controller cannot survive a reboot. */
export function darwinBootSession() {
  if (bootSession) return bootSession;
  const uuid = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', timeout: 2_000 }).trim();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid)) throw new Error('Invalid Darwin boot session UUID');
  return bootSession = `darwin:${uuid.toLowerCase()}`;
}
