import { useSyncExternalStore } from "react";
import type { TaskAction } from "../../lib/taskKeys";

const STORAGE_KEY = "taskboard-key-uses";
type Uses = Partial<Record<TaskAction, number>>;

function read(): Uses {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return stored && typeof stored === "object" ? (stored as Uses) : {};
  } catch {
    return {};
  }
}

let uses: Uses | null = null;
const listeners = new Set<() => void>();
const current = () => {
  uses ??= read();
  return uses;
};

/** Counts a used key, so the line that teaches the keys knows when it is done. */
export function noteKeyUse(action: TaskAction): void {
  uses = { ...current(), [action]: (current()[action] ?? 0) + 1 };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(uses));
  } catch {
    // Without storage the line comes back after a reload.
  }
  for (const listener of listeners) listener();
}

export const useKeyUses = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, current);
