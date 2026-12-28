import { onAccountChange, onSignOut } from "../api/client";

/** Task-derived browser storage, cleared whenever this browser is signed out. */
export const RECENT_TASKS_KEY = "taskboard-recent-tasks";
export const NOTES_SEEN_KEY = "taskboard-notes-seen";
export const LIST_OPEN_PREFIX = "taskboard:list-open:";

const TASK_KEYS = new Set([RECENT_TASKS_KEY, NOTES_SEEN_KEY]);
const listeners = new Set<() => void>();

/** Runs when task-derived storage is cleared, so in-memory copies can be dropped too. */
export function onTaskStorageCleared(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearTaskStorage(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (TASK_KEYS.has(key) || key.startsWith(LIST_OPEN_PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors.
  }
  for (const listener of listeners) listener();
}

onSignOut(clearTaskStorage);
onAccountChange(clearTaskStorage);
