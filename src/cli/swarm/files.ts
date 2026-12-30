import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
/** Nonblocking, capped reads; never follow a final symlink or read a FIFO/device. */
export function boundedRegular(
  directory: string,
  name: string,
  limit: number,
): Buffer | undefined {
  let fd: number | undefined;
  try {
    const target = join(directory, name);
    if (realpathSync(target) !== target) return;
    fd = openSync(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > limit) return;
    const bytes = Buffer.alloc(Math.min(limit + 1, before.size + 1));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) break;
      offset += count;
    }
    const after = fstatSync(fd);
    if (
      offset > limit ||
      offset !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      realpathSync(target) !== target
    )
      return;
    return bytes.subarray(0, offset);
  } catch {
    return;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
