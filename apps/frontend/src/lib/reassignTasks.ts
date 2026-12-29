import type { Task, TaskListResult } from "@taskboard/client";

/** The server accepts at most this many task ids in one bulk request. */
export const BULK_REASSIGN_MAX = 5000;

export type BulkResultLike = { batchId?: string | null; tasks?: number };
export type BulkUndoLike = { status?: string; skipped?: string[]; tasks?: number };

/** A later chunk failed and at least one earlier chunk could not be put back. */
export class ReassignRollbackError extends Error {
  readonly movedTasks: number;
  readonly originalError: unknown;

  constructor(movedTasks: number, originalError: unknown) {
    super(`Some tasks were already moved and could not be put back`);
    this.name = "ReassignRollbackError";
    this.movedTasks = movedTasks;
    this.originalError = originalError;
  }
}

/**
 * Reassigns every id, splitting at the bulk request limit. If a later chunk fails, earlier chunks
 * are undone so the failure leaves the tasks as they were.
 */
export async function reassignTasksInBulk(
  ids: readonly string[],
  assigneeId: string | null,
  bulk: (input: { ids: string[]; assigneeId: string | null }) => Promise<BulkResultLike>,
  undo: (batchId: string) => Promise<unknown>,
  { chunkSize = BULK_REASSIGN_MAX }: { chunkSize?: number } = {},
): Promise<{ batchIds: string[]; tasks: number }> {
  const unique = [...new Set(ids)];
  const size = Math.max(1, Math.floor(chunkSize));
  const batchIds: string[] = [];
  const batches: Array<{ batchId: string; tasks: number }> = [];
  let tasks = 0;
  try {
    for (let index = 0; index < unique.length; index += size) {
      const chunk = unique.slice(index, index + size);
      const result = await bulk({ ids: chunk, assigneeId });
      const count = result.tasks ?? chunk.length;
      if (result.batchId) {
        batchIds.push(result.batchId);
        batches.push({ batchId: result.batchId, tasks: count });
      }
      tasks += count;
    }
  } catch (error) {
    let movedTasks = 0;
    for (const batch of [...batches].reverse()) {
      try {
        const result = (await undo(batch.batchId)) as BulkUndoLike | undefined;
        if (result?.status === "partially_undone") {
          // Each skipped entry is a task that could not go back, so it stayed moved.
          const total = typeof result.tasks === "number" ? result.tasks : batch.tasks;
          movedTasks += Math.min(total, Math.max(1, result.skipped?.length ?? 0));
        }
      } catch {
        movedTasks += batch.tasks;
      }
    }
    if (movedTasks > 0) throw new ReassignRollbackError(movedTasks, error);
    throw error;
  }
  return { batchIds, tasks };
}

/** Undoes each reassign batch, newest first, and combines their answers for the undo toast. */
export async function undoReassignBatches(
  batchIds: readonly string[],
  undo: (batchId: string) => Promise<unknown>,
): Promise<{ status: string; skipped: string[]; tasks: number; restored: number }> {
  let undone = false;
  let partial = false;
  const skipped: string[] = [];
  let tasks = 0;
  let firstError: unknown;
  for (const batchId of [...batchIds].reverse()) {
    try {
      const result = (await undo(batchId)) as BulkUndoLike | undefined;
      if (result?.status === "partially_undone") partial = true;
      if (result?.status === "undone") undone = true;
      if (typeof result?.tasks === "number") tasks += result.tasks;
      if (result?.skipped?.length) skipped.push(...result.skipped);
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) throw firstError;
  const restored = Math.max(0, tasks - skipped.length);
  if (partial) return { status: "partially_undone", skipped, tasks, restored };
  if (!undone && batchIds.length > 0) return { status: "already_undone", skipped, tasks, restored };
  return { status: "undone", skipped, tasks, restored };
}

/** Fetches every open task assigned to one person, following the server's 500-row pages. */
export async function fetchAllOpenTasks(
  assigneeId: string,
  list: (query: {
    assigneeId: string;
    status: "open";
    limit: number;
    offset: number;
  }) => Promise<TaskListResult>,
  pageSize = 500,
): Promise<TaskListResult> {
  const size = Math.min(500, Math.max(1, Math.floor(pageSize)));
  const byId = new Map<string, Task>();
  let offset = 0;
  let total = 0;
  do {
    const page = await list({ assigneeId, status: "open", limit: size, offset });
    total = page.total;
    for (const task of page.tasks) byId.set(task.id, task);
    offset += page.tasks.length;
    if (page.tasks.length === 0) break;
  } while (offset < total);
  return { tasks: [...byId.values()], total: byId.size };
}
