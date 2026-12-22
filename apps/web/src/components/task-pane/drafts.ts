import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

const PREFIX = "taskboard-draft:";
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const listeners = new Set<() => void>();

export type DraftRecord = {
  value: string;
  /** The server value the draft started from; null when it isn't known. */
  base: string | null;
  /** The text of a save that was sent and may have arrived; null when there was none. */
  sent: string | null;
  savedAt: number;
};

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isExpired(savedAt: number, now = Date.now()): boolean {
  return !Number.isFinite(savedAt) || now - savedAt > DRAFT_TTL_MS;
}

export function readDraftRecord(key: string): DraftRecord | null {
  try {
    const raw = localStorage.getItem(`${PREFIX}${key}`);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<DraftRecord> | null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.value !== "string") {
      return null;
    }
    if (typeof parsed.savedAt !== "number" || isExpired(parsed.savedAt)) {
      return null;
    }
    return {
      value: parsed.value,
      base: typeof parsed.base === "string" ? parsed.base : null,
      sent: typeof parsed.sent === "string" ? parsed.sent : null,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function pruneExpiredDraft(key: string): void {
  try {
    const raw = localStorage.getItem(`${PREFIX}${key}`);
    if (raw === null) return;
    const parsed = JSON.parse(raw) as Partial<DraftRecord> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.value !== "string" ||
      typeof parsed.savedAt !== "number" ||
      isExpired(parsed.savedAt)
    ) {
      localStorage.removeItem(`${PREFIX}${key}`);
    }
  } catch {
    try {
      localStorage.removeItem(`${PREFIX}${key}`);
    } catch {
      // Ignore storage access errors.
    }
  }
}

export function writeDraftRecord(
  key: string,
  record: { value: string; base?: string | null; sent?: string | null } | null,
): void {
  try {
    if (record === null) {
      localStorage.removeItem(`${PREFIX}${key}`);
    } else {
      const payload: DraftRecord = {
        value: record.value,
        base: record.base ?? null,
        sent: record.sent ?? null,
        savedAt: Date.now(),
      };
      localStorage.setItem(`${PREFIX}${key}`, JSON.stringify(payload));
    }
  } catch {
    // Ignore storage access errors in private mode.
  }
  emit();
}

export function readDraft(key: string): string | null {
  return readDraftRecord(key)?.value ?? null;
}

export function writeDraft(key: string, value: string | null): void {
  writeDraftRecord(key, value === null ? null : { value });
}

/**
 * Draft persisted in localStorage so unsaved edits survive closing and reopening the pane.
 * Returns `null` when no non-expired draft is stored.
 */
export function useStoredDraft(key: string): [string | null, (value: string | null) => void] {
  useEffect(() => {
    pruneExpiredDraft(key);
  }, [key]);

  const get = useCallback(() => readDraft(key), [key]);
  const value = useSyncExternalStore(subscribe, get, () => null);
  const set = useCallback((next: string | null) => writeDraft(key, next), [key]);
  return [value, set];
}

/** A task's stored texts, one per field that has any. */
function readTaskDrafts(taskId: string): Array<{ field: string; value: string }> {
  try {
    const prefix = `${PREFIX}${taskId}:`;
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .sort()
      .flatMap((key) => {
        const value = readDraft(key.slice(PREFIX.length));
        return value?.trim() ? [{ field: key.slice(prefix.length), value }] : [];
      });
  } catch {
    return [];
  }
}

export function useTaskDrafts(taskId: string): Array<{ field: string; value: string }> {
  const get = useCallback(() => JSON.stringify(readTaskDrafts(taskId)), [taskId]);
  const stored = useSyncExternalStore(subscribe, get, () => "[]");
  return useMemo(() => JSON.parse(stored) as ReturnType<typeof readTaskDrafts>, [stored]);
}

/** Like `useStoredDraft`, with the server value the draft started from. */
export function useStoredDraftRecord(key: string): DraftRecord | null {
  useEffect(() => {
    pruneExpiredDraft(key);
  }, [key]);

  // The snapshot has to be a primitive: a freshly parsed record would never compare equal.
  const get = useCallback(() => JSON.stringify(readDraftRecord(key)), [key]);
  const stored = useSyncExternalStore(subscribe, get, () => "null");
  return useMemo(() => JSON.parse(stored) as DraftRecord | null, [stored]);
}
