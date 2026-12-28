import type { Task } from "@taskboard/client";

type VersionedTask = Pick<Task, "id" | "updatedAt"> & { progress?: Task["progress"] };

export type DuplicateTaskVersion = {
  root: string;
  /** Null while the subtasks have not loaded or their query failed. */
  subtasks: string | null;
};

function progressOf(task: VersionedTask): string {
  return task.progress ? `:${task.progress.done}/${task.progress.total}` : "";
}

/**
 * The content version duplicating copies. The root's updatedAt covers its own fields, labels and
 * properties; subtask edits don't change it, so their versions and progress are included too.
 */
export function duplicateTaskVersion(
  task: VersionedTask,
  subtasks?: readonly VersionedTask[] | null,
): DuplicateTaskVersion {
  const root = `${task.id}:${task.updatedAt}${progressOf(task)}`;
  if (subtasks == null) return { root, subtasks: null };
  return {
    root,
    subtasks: subtasks.map((subtask) => `${subtask.id}:${subtask.updatedAt}${progressOf(subtask)}`).join(","),
  };
}

export function duplicateTaskAction(version: DuplicateTaskVersion): string {
  return `${version.root}|${version.subtasks ?? "unknown"}`;
}

/**
 * Whether two versions describe the same content. Unknown subtasks (still loading or failed to load)
 * count as unchanged when the root part matches, so a retry keeps its idempotency key.
 */
export function sameDuplicateTaskVersion(a: DuplicateTaskVersion, b: DuplicateTaskVersion): boolean {
  if (a.root !== b.root) return false;
  if (a.subtasks === null || b.subtasks === null) return true;
  return a.subtasks === b.subtasks;
}

/**
 * Keeps the known subtask version when it arrives later for the same action, so a later subtask edit
 * still starts a new action; an unknown reading never forgets an earlier known one.
 */
export function keepKnownDuplicateVersion(
  previous: DuplicateTaskVersion,
  next: DuplicateTaskVersion,
): DuplicateTaskVersion {
  if (previous.subtasks !== null) return previous;
  return next.subtasks !== null ? next : previous;
}
