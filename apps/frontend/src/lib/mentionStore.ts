import type { QueryClient } from "@tanstack/react-query";
import type {
  BoardCards,
  CalendarTask,
  HomeTaskGroups,
  Task,
  TaskListResult,
  TaskMentionRef,
} from "@taskboard/client";
import { isApiError } from "../api/client";
import { findTaskInCaches } from "../api/hooks/taskCaches";
import { onTaskStorageCleared, recentTasksKey } from "./taskStorage";

const HOME_GROUPS = ["overdue", "today", "upcoming", "noDate", "doneToday"] as const;

/** Per workspace, by its query client: WEB-1 of one is another task than WEB-1 of the next. */
let picked = new WeakMap<QueryClient, Map<string, TaskMentionRef>>();
const NONE_PICKED: ReadonlyMap<string, TaskMentionRef> = new Map();
const listeners = new Set<() => void>();

export function taskToMentionRef(
  task: Pick<Task, "id" | "identifier" | "title" | "status" | "stageId" | "boardId">,
  text?: string,
): TaskMentionRef {
  return {
    text: text ?? task.identifier,
    id: task.id,
    identifier: task.identifier,
    title: task.title,
    status: task.status,
    stageId: task.stageId,
    boardId: task.boardId,
    deleted: false,
  };
}

/** Remembers a picked mention locally so it renders as a link immediately, before the server answers. */
export function rememberMention(qc: QueryClient, ref: TaskMentionRef): void {
  const pickedMentions = picked.get(qc) ?? new Map<string, TaskMentionRef>();
  picked.set(qc, pickedMentions);
  const key = ref.identifier.toUpperCase();
  pickedMentions.set(key, ref);
  if (pickedMentions.size > 200) {
    const oldest = pickedMentions.keys().next().value;
    if (oldest !== undefined) pickedMentions.delete(oldest);
  }
  for (const listener of listeners) listener();
}

export function getPickedMentions(qc: QueryClient): ReadonlyMap<string, TaskMentionRef> {
  return picked.get(qc) ?? NONE_PICKED;
}

export function subscribePickedMentions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

onTaskStorageCleared(() => {
  picked = new WeakMap();
  for (const listener of listeners) listener();
});

export function lookupCachedMentionRef(qc: QueryClient, identifier: string): TaskMentionRef | undefined {
  const cached = findTaskInCaches(qc, identifier);
  if (!cached) return undefined;
  return taskToMentionRef(cached);
}

/** Reads the command palette's recent-tasks list as a map from task id to recency rank (0 = most recent). */
export function readRecentTaskOrder(scope: string): Map<string, number> {
  const order = new Map<string, number>();
  try {
    const raw = localStorage.getItem(recentTasksKey(scope));
    if (!raw) return order;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return order;
    parsed.forEach((item, index) => {
      if (
        item &&
        typeof item === "object" &&
        "id" in item &&
        typeof (item as { id: unknown }).id === "string"
      ) {
        order.set((item as { id: string }).id, index);
      }
    });
  } catch {
    // Ignore storage errors.
  }
  return order;
}

function isTaskLike(value: unknown): value is Task {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "id" in value &&
      "identifier" in value &&
      typeof (value as Task).identifier === "string",
  );
}

/** Collects deduplicated task records across all TanStack Query caches for instant filtering. */
export function collectAllCachedTasks(qc: QueryClient): Task[] {
  const byId = new Map<string, Task>();
  const add = (task: Task) => {
    const existing = byId.get(task.id);
    if (!existing || task.updatedAt > existing.updatedAt) {
      byId.set(task.id, task);
    }
  };

  for (const { state } of qc.getQueryCache().findAll({ queryKey: ["task"] })) {
    if (isApiError(state.error) && state.error.status === 404) continue;
    const { data } = state;
    if (isTaskLike(data)) add(data);
    else if (Array.isArray(data)) {
      for (const item of data) {
        if (isTaskLike(item)) add(item);
      }
    }
  }

  for (const [key, data] of qc.getQueriesData<BoardCards>({ queryKey: ["board"] })) {
    if (key[2] !== "cards" || !data || typeof data !== "object" || !("columns" in data)) continue;
    for (const col of data.columns) {
      for (const task of col.tasks) add(task);
    }
  }

  for (const [, data] of qc.getQueriesData<HomeTaskGroups>({ queryKey: ["home"] })) {
    if (!data) continue;
    for (const group of HOME_GROUPS) {
      const list = data[group];
      if (!Array.isArray(list)) continue;
      for (const task of list) add(task as unknown as Task);
    }
  }

  for (const [, data] of qc.getQueriesData<TaskListResult>({ queryKey: ["tasks"] })) {
    if (!data?.tasks) continue;
    for (const task of data.tasks) add(task);
  }

  for (const [, data] of qc.getQueriesData<CalendarTask[]>({ queryKey: ["calendar"] })) {
    if (!Array.isArray(data)) continue;
    for (const task of data) add(task as unknown as Task);
  }

  return [...byId.values()];
}
