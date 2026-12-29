import { notesSeenKey } from "../../lib/taskStorage";

/**
 * When each task's notes were last on this screen, as the time of its newest change back then. Kept per
 * device: losing it only means that agents' new lines aren't marked once.
 */
const MAX_TASKS = 300;

function readAll(scope: string): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(notesSeenKey(scope)) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function notesSeenAt(scope: string, taskId: string): string | null {
  return readAll(scope)[taskId] ?? null;
}

export function markNotesSeen(scope: string, taskId: string, at: string): void {
  const { [taskId]: previous, ...rest } = readAll(scope);
  if (previous === at) return;
  const entries = [...Object.entries(rest), [taskId, at]];
  try {
    localStorage.setItem(notesSeenKey(scope), JSON.stringify(Object.fromEntries(entries.slice(-MAX_TASKS))));
  } catch {
    // Ignore storage access errors.
  }
}
