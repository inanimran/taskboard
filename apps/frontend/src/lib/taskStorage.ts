import { onAccountChange, onSignOut } from "../api/client";
import { onWorkspacesKnown } from "../api/scope";

/**
 * Task-derived browser storage, one of each per person and workspace: `scope` is the scope's key. It is
 * cleared whenever this browser is signed out, and for one workspace when the person loses it.
 */
const PREFIXES = {
  recentTasks: "taskboard-recent-tasks:",
  notesSeen: "taskboard-notes-seen:",
  listOpen: "taskboard:list-open:",
} as const;

export const recentTasksKey = (scope: string) => `${PREFIXES.recentTasks}${scope}`;
export const notesSeenKey = (scope: string) => `${PREFIXES.notesSeen}${scope}`;
export const listOpenKey = (scope: string, boardId: string) => `${PREFIXES.listOpen}${scope}:${boardId}`;

const listeners = new Set<() => void>();

/** Runs when task-derived storage is cleared, so in-memory copies can be dropped too. */
export function onTaskStorageCleared(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function remove(isGone: (key: string) => boolean): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (isGone(key)) localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors.
  }
}

export function clearTaskStorage(): void {
  remove((key) => Object.values(PREFIXES).some((prefix) => key.startsWith(prefix)));
  for (const listener of listeners) listener();
}

onSignOut(clearTaskStorage);
onAccountChange(clearTaskStorage);
// Also what is left of a workspace that was lost while this browser was closed.
onWorkspacesKnown(({ account, isActive }) => {
  remove((key) => {
    const prefix = Object.values(PREFIXES).find((start) => key.startsWith(`${start}${account}:`));
    if (!prefix) return false;
    const workspaceId = key.slice(prefix.length + account.length + 1).split(":")[0];
    return !isActive(`${account}:${workspaceId}`);
  });
});
