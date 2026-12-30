import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import type { Workspace } from '@anyswarm/core/sessions';
import type { Lease, Provider } from '../src/contracts/ports.js';
import type { Agent, Request } from '../src/contracts/sdk.js';

type Attempt = { agent: Agent; request: Request; lease?: Lease };

/** Record the original find keys even when an allocation never returns a lease. */
export class WorkspaceCohort {
  private pending: Attempt[];
  constructor(
    private provider: Provider,
    private file: string,
    run: string,
    offset: number,
    count: number,
  ) {
    this.pending = Array.from({ length: count }, (_, i) => ({
      agent: { kind: 'agent', id: 'member-' + (offset + i), run, generation: 1 },
      request: { requestId: randomUUID() },
    }));
  }
  private save() {
    const tmp = this.file + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(this.pending.map(({ agent, request }) => ({ agent, request }))), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(tmp, this.file);
  }
  async allocate(signal: AbortSignal, project?: Workspace) {
    this.save();
    const results = await Promise.allSettled(
      this.pending.map(async row => {
        const { agent, request } = row;
        row.lease = project
          ? await this.provider.allocateInWorkspace!(agent, request, signal, project)
          : await this.provider.allocate(agent, request, signal);
      }),
    );
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    return this.pending.map(row => row.lease!);
  }
  async drain() {
    const unresolved: Attempt[] = [];
    for (const row of this.pending) {
      try {
        if (!row.lease) {
          const found = await this.provider.find(row.agent, row.request);
          if (found === 'unknown' || found.length > 1) {
            unresolved.push(row);
            continue;
          }
          if (!found.length) continue;
          row.lease = found[0];
        }
        if (
          row.lease.generation !== row.agent.generation ||
          (await this.provider.release(row.lease, { requestId: 'release-' + row.request.requestId })) !==
            'released'
        )
          unresolved.push(row);
      } catch {
        unresolved.push(row);
      }
    }
    this.pending = unresolved;
    this.save();
    if (unresolved.length)
      throw Error(
        'Unresolved Workspace allocations. Keep the trial registry and pending.json for reconciliation.',
      );
  }
}
