import type { Query, QueryClient } from "@tanstack/react-query";
import { StaleWriteError, type Task } from "@taskboard/client";
import { noteMotion } from "../../lib/motion";
import { queryKeys } from "../keys";
import {
  addProgress,
  adjustBoardCounts,
  adjustUserOpenTasks,
  type CachedTask,
  cancelTaskFetches,
  composeTaskDependencyChanges,
  type DependencyFieldChanges,
  dependencyFieldChanges,
  emptyTaskDependencyChanges,
  findTaskInCaches,
  hasDependencyChanges,
  invalidateMentioningTasks,
  invalidateTaskViews,
  placeTask,
  refetchQueries,
  refreshTaskDependencyFields,
  refreshTaskDependencyRefs,
  restoreTask,
  restoreTaskDependencyChanges,
  snapshotTask,
  type TaskDependencyChanges,
  type TaskSnapshot,
  taskDependencyChanges,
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
  /** Dependency fields changed by the successful write that supplied `confirmed`; others stay as cached now. */
  confirmedDeps?: DependencyFieldChanges;
  /** Someone else changed the task meanwhile, so the answer may be older than what the caches hold. */
  raced?: boolean;
  /** Fetches this write stopped; they run again once it settles. */
  stopped: Query[];
  /** Dependency ref changes this write made on other tasks, to undo one ref at a time. */
  neighbors?: Map<string, TaskDependencyChanges>;
  /** Dependency ref changes this write made on its own task. */
  depChanges?: TaskDependencyChanges;
  /** Dependency fields this write's own prediction changed. */
  changedDeps?: DependencyFieldChanges;
  /** This write changes the assignee, so Home's attention rows need a fresh server answer after it settles. */
  assigneeChanged?: boolean;
};

/** A workspace's task writes in flight. Overlapping ones can answer out of order, so they end with a refetch. */
type WritesState = { writes: Set<TaskWrite>; overlapped: boolean };
const states = new WeakMap<QueryClient, WritesState>();

function stateOf(qc: QueryClient): WritesState {
  let state = states.get(qc);
  if (!state) {
    state = { writes: new Set(), overlapped: false };
    states.set(qc, state);
  }
  return state;
}

/** Tells the writes in flight about a change made elsewhere, to one task or possibly to any. */
export function noteForeignChange(qc: QueryClient, taskId?: string): void {
  for (const write of stateOf(qc).writes) {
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
  const state = stateOf(qc);
  if (state.writes.size > 0) state.overlapped = true;
  state.writes.add(write);
  return write;
}

/** Shows the expected result of a write until the server answers. */
export function predictTask(qc: QueryClient, write: TaskWrite, task: CachedTask): void {
  placeTask(qc, task, { before: write.before, predicted: true });
  write.predicted = task;
  if (write.before) {
    write.changedDeps = dependencyFieldChanges(write.before, task);
    write.depChanges = taskDependencyChanges(write.before, task);
    if ((write.before.assigneeId ?? null) !== (task.assigneeId ?? null)) write.assigneeChanged = true;
  }
}

/** Updates dependency refs for a prediction and remembers what to restore if it fails. */
export function predictDependencyNeighbors(qc: QueryClient, write: TaskWrite, task: CachedTask): void {
  updateDependencyNeighbors(qc, task, {
    predicted: true,
    onChange: (change) => {
      if (!hasDependencyChanges(change.changes)) return;
      const neighbors = write.neighbors ?? new Map();
      const existing = neighbors.get(change.id);
      neighbors.set(
        change.id,
        existing
          ? composeTaskDependencyChanges(existing, change.changes)
          : composeTaskDependencyChanges(emptyTaskDependencyChanges(), change.changes),
      );
      write.neighbors = neighbors;
    },
  });
}

/** The other writes to the same task that are still waiting, oldest first. */
const overlapping = (qc: QueryClient, write: TaskWrite) =>
  [...stateOf(qc).writes].filter((other) => other !== write && other.key === write.key);

function confirm(write: TaskWrite, task: CachedTask | undefined, source?: TaskWrite | "all"): void {
  if (!task || (write.confirmed && write.confirmed.updatedAt > task.updatedAt)) return;
  write.confirmed = task;
  if (source === "all") {
    write.confirmedDeps = { dependsOn: true, requiredBy: true };
  } else if (source?.changedDeps) {
    const current = write.confirmedDeps ?? { dependsOn: false, requiredBy: false };
    write.confirmedDeps = {
      dependsOn: current.dependsOn || source.changedDeps.dependsOn,
      requiredBy: current.requiredBy || source.changedDeps.requiredBy,
    };
  }
}

/**
 * Leaves the caches alone while other writes to the same task are waiting: what they predicted should
 * stay. They keep the answer instead, in case they fail. Returns whether there were any.
 */
function deferTo(others: TaskWrite[], task: CachedTask, source?: TaskWrite): boolean {
  for (const other of others) confirm(other, task, source);
  return others.length > 0;
}

/** Ends a write. `refetch` asks for everything again: after a failure, or when the answer is partial. */
export function endTaskWrite(qc: QueryClient, write: TaskWrite | undefined, refetch: boolean): void {
  if (!write) {
    if (refetch) invalidateTaskViews(qc);
    return;
  }
  const state = stateOf(qc);
  state.writes.delete(write);
  const wasOverlapped = state.overlapped && state.writes.size === 0;
  if (state.writes.size === 0) state.overlapped = false;
  if (refetch || wasOverlapped || write.raced) {
    invalidateTaskViews(qc);
    void qc.invalidateQueries({ queryKey: queryKeys.users, refetchType: "none" });
  } else {
    refetchQueries(qc, write.stopped);
    void qc.invalidateQueries({ queryKey: queryKeys.activity() });
  }
  // An own assignee change can move a reminder or open question onto my Home; ask for it once settled.
  if (write.assigneeChanged) void qc.invalidateQueries({ queryKey: queryKeys.home() });
  // Tasks that mention this one show its title and stage, so refresh them after our own change too.
  invalidateMentioningTasks(qc, [write.key]);
}

/**
 * Undoes the prediction of a failed write. A newer write to the task began from that prediction, so it
 * takes over what to go back to; otherwise its own failure would bring this one's text back.
 */
export function rollBackTaskWrite(qc: QueryClient, write: TaskWrite | undefined, error?: unknown): void {
  if (!write) return;
  if (error instanceof StaleWriteError) confirm(write, error.task, "all");
  const all = [...stateOf(qc).writes];
  const newer = all.slice(all.indexOf(write) + 1).find((other) => other.key === write.key);
  if (newer) {
    newer.snapshot = write.snapshot;
    newer.before = write.before;
    confirm(newer, write.confirmed);
    if (write.confirmedDeps) {
      const current = newer.confirmedDeps ?? { dependsOn: false, requiredBy: false };
      newer.confirmedDeps = {
        dependsOn: current.dependsOn || write.confirmedDeps.dependsOn,
        requiredBy: current.requiredBy || write.confirmedDeps.requiredBy,
      };
    }
    if (write.changedDeps) {
      const changed = newer.changedDeps ?? { dependsOn: false, requiredBy: false };
      newer.changedDeps = {
        dependsOn: changed.dependsOn || write.changedDeps.dependsOn,
        requiredBy: changed.requiredBy || write.changedDeps.requiredBy,
      };
    }
    if (write.depChanges) {
      newer.depChanges = newer.depChanges
        ? composeTaskDependencyChanges(write.depChanges, newer.depChanges)
        : composeTaskDependencyChanges(emptyTaskDependencyChanges(), write.depChanges);
    }
    if (write.neighbors) {
      const neighbors = newer.neighbors ?? new Map();
      for (const [id, changes] of write.neighbors) {
        const existing = neighbors.get(id);
        neighbors.set(
          id,
          existing
            ? composeTaskDependencyChanges(changes, existing)
            : composeTaskDependencyChanges(emptyTaskDependencyChanges(), changes),
        );
      }
      newer.neighbors = neighbors;
    }
    return;
  }
  const current = findTaskInCaches(qc, write.key);
  const known = [write.before?.updatedAt, write.predicted?.updatedAt];
  const liveChanged = Boolean(write.raced && current && !known.includes(current.updatedAt));
  if (write.snapshot && !liveChanged) {
    restoreTask(write.snapshot, { qc });
    if (write.depChanges) restoreTaskDependencyChanges(qc, write.key, write.depChanges);
    refreshTaskDependencyFields(qc, write.key);
    const restored = findTaskInCaches(qc, write.key);
    if (restored) updateDependencyNeighbors(qc, restored, { predicted: true });
  }
  if (write.neighbors) {
    for (const [id, changes] of write.neighbors) {
      restoreTaskDependencyChanges(qc, id, changes);
    }
  }
  if (write.confirmed) {
    const current = findTaskInCaches(qc, write.key);
    const confirmed = refreshTaskDependencyRefs(qc, write.confirmed);
    const changed = write.changedDeps;
    const applyDeps = write.confirmedDeps;
    const applyDependsOn = applyDeps?.dependsOn === true || changed?.dependsOn === true;
    const applyRequiredBy = applyDeps?.requiredBy === true || changed?.requiredBy === true;
    const task =
      current && !(applyDependsOn && applyRequiredBy)
        ? {
            ...confirmed,
            ...(applyDependsOn ? {} : { dependsOn: current.dependsOn }),
            ...(applyRequiredBy ? {} : { requiredBy: current.requiredBy }),
            openDependencies: (applyDependsOn ? confirmed.dependsOn : current.dependsOn).filter(
              (ref) => ref.status === "open",
            ).length,
          }
        : confirmed;
    placeTask(qc, task, { before: write.before, predicted: true });
    updateDependencyNeighbors(qc, task, { predicted: true });
  }
}

/**
 * Writes the server's answer for one task into every cache, including the counts that follow from it.
 * Returns false when something stale is left that only a refetch can fix.
 */
export function commitTask(qc: QueryClient, task: Task, write: TaskWrite): boolean {
  if (deferTo(overlapping(qc, write), task, write)) return true;
  // A newer answer that arrived while this one was still on its way stays the one to show.
  const newest = write.confirmed && write.confirmed.updatedAt > task.updatedAt ? write.confirmed : task;
  if (write.raced) {
    // Neither what the write found nor what it predicted, so fetched since: don't step back from it.
    const cached = findTaskInCaches(qc, newest.id);
    const known = [write.before?.updatedAt, write.predicted?.updatedAt];
    if (cached && !known.includes(cached.updatedAt) && cached.updatedAt > newest.updatedAt) return false;
  }
  const resolved = refreshTaskDependencyRefs(qc, newest);
  qc.setQueryData(queryKeys.task(newest.id), resolved);
  qc.setQueryData(queryKeys.task(newest.identifier), resolved);
  const { before } = write;
  placeTask(qc, resolved, { before: write.predicted ?? before });
  updateDependencyNeighbors(qc, resolved, { predicted: true });
  adjustUserOpenTasks(qc, before ?? null, resolved);
  if (!before) return false;
  adjustBoardCounts(qc, before, resolved);
  // A new board renumbers the task and its subtasks; a new parent shifts progress on both sides.
  return before.boardId === resolved.boardId && before.parentTaskId === resolved.parentTaskId;
}

/** Adds a task the server just created. */
export function commitNewTask(qc: QueryClient, task: Task): boolean {
  // Already on screen as a placeholder, or typed right where it appears: a tint is enough.
  noteMotion(task.id, "drop");
  qc.setQueryData(queryKeys.task(task.id), task);
  qc.setQueryData(queryKeys.task(task.identifier), task);
  placeTask(qc, task);
  adjustBoardCounts(qc, null, task);
  adjustUserOpenTasks(qc, null, task);
  const done = task.progress.done + (task.status === "done" ? 1 : 0);
  return addProgress(qc, task.parentTaskId, { done, total: task.progress.total + 1 });
}

/** Shows a task as done or open. Lists let its old row stay for a moment, so none jumps under the pointer. */
export function predictStatus(qc: QueryClient, write: TaskWrite, status: Task["status"]): void {
  if (!write.before) return;
  const task = { ...write.before, ...statusFields(status, new Date().toISOString()) };
  predictTask(qc, write, task);
  predictDependencyNeighbors(qc, write, task);
}

const statusFields = (status: Task["status"], now: string) =>
  status === "done"
    ? { status, completedAt: now, updatedAt: now }
    : { status, completedAt: null, updatedAt: now };

/** Moves a completed task to where it now belongs. The server only answers with ids. */
export function commitCompleted(qc: QueryClient, write: TaskWrite): boolean {
  const done = statusFields("done", new Date().toISOString());
  const others = overlapping(qc, write);
  // The oldest write saw the task before any of them predicted something.
  const oldest = [...stateOf(qc).writes].find((other) => other.key === write.key);
  const known = write.confirmed ?? oldest?.before;
  if (known && deferTo(others, { ...known, ...done }, write)) return true;
  if (!write.before) return false;
  const task = { ...write.before, ...done };
  placeTask(qc, task, { before: write.predicted ?? write.before });
  updateDependencyNeighbors(qc, task, { predicted: true });
  adjustBoardCounts(qc, write.before, task);
  adjustUserOpenTasks(qc, write.before, task);
  return addProgress(qc, task.parentTaskId, { done: 1, total: 0 });
}
