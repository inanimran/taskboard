import type { Task, TaskDependencyRef } from "@taskboard/client";

export const MAX_DEPENDENCIES = 20;

/** The reference shape a dependency list stores for another task. */
export function dependencyRef(task: Task): TaskDependencyRef {
  return {
    id: task.id,
    identifier: task.identifier,
    title: task.title,
    status: task.status,
    stageId: task.stageId,
  };
}

/**
 * Open tasks of the same board that may be picked as a dependency of `task`: not itself, not an
 * ancestor or descendant, not already chosen, and nothing that would close a circle. Recent first.
 */
export function pickableDependencies(task: Task, boardTasks: readonly Task[]): Task[] {
  const byId = new Map<string, Task>();
  for (const item of boardTasks) byId.set(item.id, item);
  byId.set(task.id, task);

  const ancestors = new Set<string>();
  for (let id = task.parentTaskId; id && !ancestors.has(id); ) {
    ancestors.add(id);
    id = byId.get(id)?.parentTaskId ?? null;
  }

  const children = new Map<string, string[]>();
  for (const item of boardTasks) {
    if (!item.parentTaskId) continue;
    const list = children.get(item.parentTaskId);
    if (list) list.push(item.id);
    else children.set(item.parentTaskId, [item.id]);
  }
  const descendants = new Set<string>();
  const queue = [...(children.get(task.id) ?? [])];
  while (queue.length > 0) {
    const id = queue.pop();
    if (!id || descendants.has(id)) continue;
    descendants.add(id);
    queue.push(...(children.get(id) ?? []));
  }

  const chosen = new Set(task.dependsOn.map((dep) => dep.id));
  const wouldCloseCircle = (candidateId: string): boolean => {
    // Adding task -> candidate closes a circle when candidate already waits for task, directly or not.
    const seen = new Set<string>();
    const stack = [candidateId];
    while (stack.length > 0) {
      const id = stack.pop();
      if (!id || seen.has(id)) continue;
      if (id === task.id) return true;
      seen.add(id);
      const held = byId.get(id);
      if (held) for (const dep of held.dependsOn) stack.push(dep.id);
    }
    return false;
  };

  return boardTasks
    .filter(
      (item) =>
        item.id !== task.id &&
        item.boardId === task.boardId &&
        item.status === "open" &&
        !chosen.has(item.id) &&
        !ancestors.has(item.id) &&
        !descendants.has(item.id) &&
        !wouldCloseCircle(item.id),
    )
    .sort(
      (a, b) =>
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.createdAt.localeCompare(a.createdAt) ||
        b.identifier.localeCompare(a.identifier),
    );
}

/** Filters candidates by identifier or title, case-insensitively. */
export function filterDependencyCandidates(candidates: readonly Task[], query: string): Task[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...candidates];
  return candidates.filter(
    (item) =>
      item.identifier.toLowerCase().includes(needle) || (item.title ?? "").toLowerCase().includes(needle),
  );
}
