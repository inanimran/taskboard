import type { Query, QueryClient } from "@tanstack/react-query";
import { StaleWriteError, type Task } from "@taskboard/client";
import { noteMotion } from "../../lib/motion";
import { queryKeys } from "../keys";
import {
  addProgress,
  adjustBoardCounts,
  type CachedTask,
  cancelTaskFetches,
  findTaskInCaches,
  invalidateMentioningTasks,
  invalidateTaskViews,
  placeTask,
  refetchQueries,
  restoreTask,
  snapshotTask,
  type TaskSnapshot,
  updateDependencyNeighbors,
} from "./taskCaches";

export type TaskWrite = {
  key: string;
  /** The task as cached when the write began. */
  before: CachedTask | undefined;
  /** What the caches show since, if the write predicted its result. */
  predicted?: CachedTask;
  snapshot: TaskSnapshot | undefined;
  /** The newest answer to an overlapping write to this task: truer than `snapshot`, which predates it. */
  confirmed?: CachedTask;
  /** Someone else changed the task meanwhile, so the answer may be older than what the caches hold. */
  raced?: boolean;
  /** Fetches this write stopped; they run again once it settles. */
  stopped: Query[];
};

/** Task writes in flight. Overlapping ones can answer out of order, so they end with a refetch. */
const writes = new Set<TaskWrite>();
let overlapped = false;

/** Tells the writes in flight about a change made elsewhere, to one task or possibly to any. */
export function noteForeignChange(taskId?: string): void {
  for (const write of writes) {
    if (taskId === undefined || write.key === taskId) write.raced = true;
  }
}

/** Starts an optimistic write. Update the caches right after this, in the same tick. */
export function beginTaskWrite(qc: QueryClient, idOrKey: string): TaskWrite {
  const stopped = cancelTaskFetches(qc);
  const before = findTaskInCaches(qc, idOrKey);
  const write: TaskWrite = {
    key: before?.id ?? idOrKey,
    before,
    snapshot: before && snapshotTask(qc, before.id),
    stopped,
  };
  if (writes.size > 0) overlapped = true;
  writes.add(write);
  return write;
}

/** Shows the expected result of a write until the server answers. */
export function predictTask(qc: QueryClient, write: TaskWrite, task: CachedTask): void {
  placeTask(qc, task, { before: write.before, predicted: true });
  write.predicted = task;
}

/** The other writes to the same task that are still waiting, oldest first. */
const overlapping = (write: TaskWrite) =>
  [...writes].filter((other) => other !== write && other.key === write.key);

function confirm(write: TaskWrite, task: CachedTask | undefined): void {
  if (task && !(write.confirmed && write.confirmed.updatedAt > task.updatedAt)) write.confirmed = task;
}

/**
 * Leaves the caches alone while other writes to the same task are waiting: what they predicted should
 * stay. They keep the answer instead, in case they fail. Returns whether there were any.
 */
function deferTo(others: TaskWrite[], task: CachedTask): boolean {
  for (const other of others) confirm(other, task);
  return others.length > 0;
}

/** Ends a write. `refetch` asks for everything again: after a failure, or when the answer is partial. */
export function endTaskWrite(qc: QueryClient, write: TaskWrite | undefined, refetch: boolean): void {
  if (!write) {
    if (refetch) invalidateTaskViews(qc);
    return;
  }
  writes.delete(write);
  const wasOverlapped = overlapped && writes.size === 0;
  if (writes.size === 0) overlapped = false;
  if (refetch || wasOverlapped || write.raced) invalidateTaskViews(qc);
  else {
    refetchQueries(qc, write.stopped);
    void qc.invalidateQueries({ queryKey: queryKeys.activity() });
  }
  // Tasks that mention this one show its title and stage, so refresh them after our own change too.
  invalidateMentioningTasks(qc, [write.key]);
}

/**
 * Undoes the prediction of a failed write. A newer write to the task began from that prediction, so it
 * takes over what to go back to; otherwise its own failure would bring this one's text back.
 */
export function rollBackTaskWrite(qc: QueryClient, write: TaskWrite | undefined, error?: unknown): void {
  if (!write) return;
  if (error instanceof StaleWriteError) confirm(write, error.task);
  const all = [...writes];
  const newer = all.slice(all.indexOf(write) + 1).find((other) => other.key === write.key);
  if (newer) {
    newer.snapshot = write.snapshot;
    newer.before = write.before;
    confirm(newer, write.confirmed);
    return;
  }
  if (write.snapshot) restoreTask(write.snapshot);
  if (write.confirmed) placeTask(qc, write.confirmed, { before: write.before, predicted: true });
}

/**
 * Writes the server's answer for one task into every cache, including the counts that follow from it.
 * Returns false when something stale is left that only a refetch can fix.
 */
export function commitTask(qc: QueryClient, task: Task, write: TaskWrite): boolean {
  if (deferTo(overlapping(write), task)) return true;
  if (write.raced) {
    // Neither what the write found nor what it predicted, so fetched since: don't step back from it.
    const cached = findTaskInCaches(qc, task.id);
    const known = [write.before?.updatedAt, write.predicted?.updatedAt];
    if (cached && !known.includes(cached.updatedAt) && cached.updatedAt > task.updatedAt) return false;
  }
  qc.setQueryData(queryKeys.task(task.id), task);
  qc.setQueryData(queryKeys.task(task.identifier), task);
  const { before } = write;
  placeTask(qc, task, { before: write.predicted ?? before });
  updateDependencyNeighbors(qc, task, { predicted: true });
  if (!before) return false;
  adjustBoardCounts(qc, before, task);
  // A new board renumbers the task and its subtasks; a new parent shifts progress on both sides.
  return before.boardId === task.boardId && before.parentTaskId === task.parentTaskId;
}

/** Adds a task the server just created. */
export function commitNewTask(qc: QueryClient, task: Task): boolean {
  // Already on screen as a placeholder, or typed right where it appears: a tint is enough.
  noteMotion(task.id, "drop");
  qc.setQueryData(queryKeys.task(task.id), task);
  qc.setQueryData(queryKeys.task(task.identifier), task);
  placeTask(qc, task);
  adjustBoardCounts(qc, null, task);
  const done = task.progress.done + (task.status === "done" ? 1 : 0);
  return addProgress(qc, task.parentTaskId, { done, total: task.progress.total + 1 });
}

/** Shows a task as done or open. Lists let its old row stay for a moment, so none jumps under the pointer. */
export function predictStatus(qc: QueryClient, write: TaskWrite, status: Task["status"]): void {
  if (!write.before) return;
  const task = { ...write.before, ...statusFields(status, new Date().toISOString()) };
  predictTask(qc, write, task);
  updateDependencyNeighbors(qc, task, { predicted: true });
}

const statusFields = (status: Task["status"], now: string) =>
  status === "done"
    ? { status, completedAt: now, updatedAt: now }
    : { status, completedAt: null, updatedAt: now };

/** Moves a completed task to where it now belongs. The server only answers with ids. */
export function commitCompleted(qc: QueryClient, write: TaskWrite): boolean {
  const done = statusFields("done", new Date().toISOString());
  const others = overlapping(write);
  // The oldest write saw the task before any of them predicted something.
  const oldest = [...writes].find((other) => other.key === write.key);
  const known = write.confirmed ?? oldest?.before;
  if (known && deferTo(others, { ...known, ...done })) return true;
  if (!write.before) return false;
  const task = { ...write.before, ...done };
  placeTask(qc, task, { before: write.predicted ?? write.before });
  updateDependencyNeighbors(qc, task, { predicted: true });
  adjustBoardCounts(qc, write.before, task);
  return addProgress(qc, task.parentTaskId, { done: 1, total: 0 });
}
