export const EVENT_COALESCE_MS = 100;
export const EVENT_MIN_REFRESH_MS = 1000;

/** Wait: briefly after an idle period, or until 1 s after the last refresh during a burst. */
export function eventFlushDelay(
  now: number,
  lastFlushAt: number | null,
  coalesceMs = EVENT_COALESCE_MS,
  minRefreshMs = EVENT_MIN_REFRESH_MS,
): number {
  if (lastFlushAt === null) return coalesceMs;
  const sinceLastFlush = now - lastFlushAt;
  if (sinceLastFlush >= minRefreshMs) return coalesceMs;
  return Math.max(coalesceMs, minRefreshMs - sinceLastFlush);
}
