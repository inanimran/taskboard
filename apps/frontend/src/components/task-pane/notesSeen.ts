import { NOTES_SEEN_KEY } from "../../lib/taskStorage";

/**
 * When each task's notes were last on this screen, as the time of its newest change back then. Kept per
 * device: losing it only means that agents' new lines aren't marked once.
 */
const KEY = NOTES_SEEN_KEY;
const MAX_TASKS = 300;

function readAll(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function notesSeenAt(taskId: string): string | null {
  return readAll()[taskId] ?? null;
}

export function markNotesSeen(taskId: string, at: string): void {
  const { [taskId]: previous, ...rest } = readAll();
  if (previous === at) return;
  const entries = [...Object.entries(rest), [taskId, at]];
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_TASKS))));
  } catch {
    // Ignore storage access errors.
  }
}
