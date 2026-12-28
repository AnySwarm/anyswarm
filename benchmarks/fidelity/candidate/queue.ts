import type { Json } from '@anyswarm/core/build';

type Work = {
  op: string;
  input: Json;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

/** A single reader per member. The queue orders prescribed fixture actions,
 * keeping all authority and execution in the current AgentPort. */
export class Queue {
  #jobs: Work[] = [];
  #wake?: () => void;
  closed = false;

  async next() {
    while (!this.#jobs.length && !this.closed) await new Promise<void>((resolve) => (this.#wake = resolve));
    return this.#jobs.shift();
  }

  invoke<T = unknown>(op: string, input: unknown): Promise<T> {
    if (this.closed) return Promise.reject(Error('Inactive fixture member'));
    return new Promise<T>((resolve, reject) => {
      this.#jobs.push({
        op,
        input: JSON.parse(JSON.stringify(input)),
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.#wake?.();
    });
  }

  close() {
    this.closed = true;
    for (const job of this.#jobs.splice(0)) job.reject(Error('Fixture closed before execution'));
    this.#wake?.();
  }
}
