import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent } from '../../contracts/sdk.js';
import { directoryIdentity, verifyWorkspace, type Workspace } from '../../environments/workspace.js';
import { check, failure } from './commands.js';

type Occupancy = {
  project: Workspace;
  id: string;
  lock?: string;
  lockStamp?: string;
  ownerRemoved?: boolean;
  users: Map<string, Agent>;
  closed: boolean;
};

/** One instance per Run. Synchronous admission never yields between verification and reservation. */
export class Projects {
  private readonly held = new Map<string, Occupancy>();
  private closing = false;

  attach(project: Workspace, agent: Agent, operation: string) {
    check(!this.closing, 'CLOSING');
    const { identity, control } = verifyWorkspace(project);
    let row = this.held.get(identity);
    if (!row) {
      const id = randomUUID();
      const lock = control && join(control, 'writer');
      if (lock) {
        try {
          mkdirSync(lock, { mode: 0o700 });
        } catch {
          throw failure('CONFLICT');
        }
      }
      row = {
        project,
        id,
        lock,
        lockStamp: lock && directoryIdentity(lock, true),
        users: new Map(),
        closed: false,
      };
      this.held.set(identity, row);
      if (lock) writeFileSync(join(lock, id), agent.run, { flag: 'wx', mode: 0o600 });
    }
    check(!row.users.has(operation) && row.lock === (control && join(control, 'writer')), 'CONFLICT');
    if (row.lock) {
      check(
        directoryIdentity(row.lock, true) === row.lockStamp &&
          readFileSync(join(row.lock, row.id), 'utf8') === agent.run,
        'CONFLICT',
      );
    }
    if (row.lock)
      writeFileSync(join(row.lock, operation), JSON.stringify({ agent, operation }), {
        flag: 'wx',
        mode: 0o600,
      });
    row.users.set(operation, agent);
    const owner = row;
    return () => {
      if (owner.users.get(operation) !== agent) return;
      if (owner.lock) {
        verifyWorkspace(owner.project);
        check(directoryIdentity(owner.lock, true) === owner.lockStamp, 'CONFLICT');
        check(readFileSync(join(owner.lock, owner.id), 'utf8') === agent.run, 'CONFLICT');
        unlinkSync(join(owner.lock, operation));
      }
      owner.users.delete(operation);
    };
  }

  fence() {
    this.closing = true;
  }

  settle() {
    for (const row of this.held.values()) {
      if (row.users.size || row.closed) continue;
      try {
        if (row.lock) {
          verifyWorkspace(row.project);
          // Retain the lock directory identity across a failed final rmdir.
          // Only this Run can have observed successful removal of its own token.
          check(directoryIdentity(row.lock, true) === row.lockStamp, 'CONFLICT');
          if (!row.ownerRemoved) {
            check(readdirSync(row.lock).length === 1, 'CONFLICT');
            unlinkSync(join(row.lock, row.id));
            row.ownerRemoved = true;
          }
          rmdirSync(row.lock);
        }
        row.closed = true;
      } catch {
        /* Loss of identity or an unaccounted attachment keeps the project pending. */
      }
    }
  }

  inventory() {
    return [...this.held.values()].map(row => ({
      id: row.id,
      kind: row.project.kind,
      state: row.closed ? ('preserved' as const) : ('pending' as const),
      users: [...row.users.keys()],
    }));
  }
}
