import { failure } from '../../contracts/commands.js';
import type { HostOptions } from '../../run/options.js';

// FIFO permits belong to a Host. A permit stays occupied until the underlying
// operation settles. A caller's deadline is not evidence of provider completion.
export class Lane {
  private active = 0;
  private readonly waiting = new Set<() => void>();
  private readonly limit: number;

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw failure('INVALID');
    this.limit = limit;
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const leave = await this.acquire();
    try {
      return await operation();
    } finally {
      leave();
    }
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw failure('CLOSING');
    if (this.active < this.limit) this.active++;
    else {
      await new Promise<void>((resolve, reject) => {
        const admit = () => {
          this.waiting.delete(admit);
          signal?.removeEventListener('abort', cancel);
          resolve();
        };
        const cancel = () => {
          this.waiting.delete(admit);
          reject(failure('CLOSING'));
        };
        this.waiting.add(admit);
        signal?.addEventListener('abort', cancel, { once: true });
      });
    }
    return () => {
      const next = this.waiting.values().next().value;
      if (next) next(); // Transfer the slot without making it available to new arrivals.
      else this.active--;
    };
  }
}

export type Deployment = HostOptions & { preparing: Lane; stopping: Lane; cleaning: Lane };
