import type { Handle, ObservationCursor } from "../../contracts/sdk.js";
/** Diagnostic observation never drives paid work or substitutes for policy events. */
export async function watchRuntime(
  handle: Handle,
  emit: (kind: string, cursor: ObservationCursor) => void,
  signal: AbortSignal,
  after?: ObservationCursor,
) {
  let cursor = after ?? (await handle.snapshot()).cursor;
  while (!signal.aborted) {
    try {
      for await (const fact of handle.watch(handle.run, {
        after: cursor,
        signal,
      })) {
        cursor = fact.cursor;
        emit(fact.kind, cursor);
      }
      return;
    } catch (error) {
      if (signal.aborted) return;
      if ((error as { code?: string }).code !== "GAP") {
        emit("observation.unavailable", cursor);
        return;
      }
      const snapshot = await handle.snapshot();
      cursor = snapshot.cursor;
      emit("observation.gap", cursor);
    }
  }
}
