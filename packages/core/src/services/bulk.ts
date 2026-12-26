import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { logActivity } from "./activity";
import { firstStage, requireActiveBoard, resolveBoardId } from "./boards";
import { completeTask, reopenTask } from "./completion";
import {
  dependencyIds,
  dependencyOwnerIdsTouching,
  restoreDependencyIds,
  writeDependencyChange,
} from "./dependencies";
import { setTaskLabels, taskLabelIds } from "./labels";
import {
  describeTaskPropertyChanges,
  type PropertyChangeMap,
  replaceTaskPropertyValues,
  taskPropertyValuesRaw,
} from "./properties";
import { reminderStateFor } from "./reminders";
import { type BatchOp, type TaskPriority, type TaskRow, validatePriority } from "./shared";
import { getStage } from "./stages";
import {
  getTaskRow,
  occurrenceEditedSinceSpawn,
  requireTaskRow,
  resolveTaskId,
  taskDescendantIds,
} from "./taskRows";
import { deleteTask, type TaskPatch, undoBoardMoveInTx, updateTaskInTx } from "./tasks";
import { batchIdOf, restoreBatch } from "./trash";
import { chunks } from "./util";

const A = schema.tasks;

function anyTaskRow(ctx: Ctx, id: string): TaskRow | null {
  return ctx.db.select().from(A).where(eq(A.id, id)).get() ?? null;
}

export type BulkPatch = {
  complete?: boolean;
  reopen?: boolean;
  stageId?: string | null;
  boardId?: string | null;
  dueAt?: string | null;
  remindOffset?: number | null;
  recurrence?: string | null;
  priority?: TaskPriority | "none";
  addLabelIds?: string[];
  removeLabelIds?: string[];
  dependsOn?: string[];
  addDependsOn?: string[];
  removeDependsOn?: string[];
  delete?: boolean;
};

export type TaskBulkResult = {
  batchId: string | null;
  dryRun: boolean;
  /** Number of selected tasks the edit touches (live ones). */
  tasks: number;
  /** Additional descendants completed, moved or deleted with them. */
  subtasks: number;
};

function bulkSubtreeIds(ctx: Ctx, rows: TaskRow[]): string[] {
  const roots = new Set(rows.map((r) => r.id));
  return [...new Set(rows.flatMap((r) => taskDescendantIds(ctx, r.id)).filter((id) => !roots.has(id)))];
}

function completedAtOf(ctx: Ctx, taskId: string): string | null {
  return (
    ctx.db.select({ completedAt: A.completedAt }).from(A).where(eq(A.id, taskId)).get()?.completedAt ?? null
  );
}

/**
 * Bulk edit with a dry run. A real run writes a `task_batches` row holding each changed field's
 * previous value, so `undoBatch` can put everything back (including a board move's descendant
 * boards and stage, a completion's spawned occurrence, and labels).
 */
export function bulkUpdateTasks(
  ctx: Ctx,
  ids: string[],
  patch: BulkPatch,
  opts: { dryRun?: boolean } = {},
): TaskBulkResult {
  const exclusive = (["complete", "reopen", "delete"] as const).filter((key) => patch[key] === true);
  if (exclusive.length > 1) {
    throw new ServiceError("invalid", "complete, reopen and delete cannot be combined");
  }
  if (exclusive.length === 1) {
    const action = exclusive[0];
    const other = Object.entries(patch).filter(([key, value]) => key !== action && value !== undefined);
    if (other.length) {
      throw new ServiceError("invalid", `${action} cannot be combined with other fields`);
    }
  }
  const unique = [...new Set(ids)];
  const rows: TaskRow[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const raw of unique) {
    const id = resolveTaskId(ctx, raw);
    const row = getTaskRow(ctx, id);
    if (!row) {
      unknown.push(raw);
      continue;
    }
    if (!seen.has(row.id)) {
      seen.add(row.id);
      rows.push(row);
    }
  }
  if (unknown.length) throw new ServiceError("invalid", `ids: unknown task ${unknown.join(", ")}`);
  if (patch.boardId !== undefined || patch.complete) {
    const depthOf = (row: TaskRow): number => {
      let depth = 0;
      let parentId = row.parentTaskId;
      const seen = new Set<string>([row.id]);
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        depth += 1;
        parentId = anyTaskRow(ctx, parentId)?.parentTaskId ?? null;
      }
      return depth;
    };
    const depths = new Map(rows.map((row) => [row.id, depthOf(row)]));
    rows.sort((a, b) => (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0));
  }
  const patchBoardId =
    patch.boardId === undefined || patch.boardId === null
      ? patch.boardId
      : (resolveBoardId(ctx, patch.boardId) ?? patch.boardId);
  if (patchBoardId) requireActiveBoard(ctx, patchBoardId);
  if (patch.stageId) {
    const stage = getStage(ctx, patch.stageId);
    if (!stage) throw new ServiceError("not_found", "Stage not found");
    if (patchBoardId && stage.boardId !== patchBoardId) {
      throw new ServiceError("invalid", "stageId: that stage is not on this board");
    }
  }
  if (patch.priority !== undefined) validatePriority(patch.priority);
  const withSubtasks = Boolean(patch.complete || patch.delete || patchBoardId !== undefined);
  const subtasks = withSubtasks ? bulkSubtreeIds(ctx, rows).length : 0;
  if (opts.dryRun) return { batchId: null, dryRun: true, tasks: rows.length, subtasks };

  return tx(ctx, () => {
    const batchId = randomUUID();
    const ops: BatchOp[] = [];
    const recorded = new Map<string, BatchOp>();
    const record = (taskId: string, field: string, from: unknown, to: unknown) => {
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      const key = `${taskId}:${field}`;
      const existing = recorded.get(key);
      if (existing) {
        existing.to = to;
        if (JSON.stringify(existing.from) === JSON.stringify(existing.to)) {
          const index = ops.indexOf(existing);
          if (index >= 0) ops.splice(index, 1);
          recorded.delete(key);
        }
        return;
      }
      const op: BatchOp = { taskId, field, from, to };
      recorded.set(key, op);
      ops.push(op);
    };
    for (const row of rows) {
      if (!getTaskRow(ctx, row.id)) continue;
      if (patch.delete) {
        ops.push({
          taskId: row.id,
          field: "__trash_batch",
          from: null,
          to: batchIdOf("task", row.id),
        });
        const beforeDelete = new Map(
          [row.id, ...taskDescendantIds(ctx, row.id)].map((id) => [id, anyTaskRow(ctx, id)]),
        );
        deleteTask(ctx, row.id);
        for (const [id, before] of beforeDelete) {
          const after = anyTaskRow(ctx, id);
          if (!before || !after) continue;
          record(id, "remindedAt", before.remindedAt, after.remindedAt);
          record(id, "reminderSeenAt", before.reminderSeenAt, after.reminderSeenAt);
        }
        continue;
      }
      if (patch.complete) {
        if (anyTaskRow(ctx, row.id)?.status !== "open") continue;
        const beforeById = new Map<string, TaskRow | null>(
          [row.id, ...taskDescendantIds(ctx, row.id)].map((id) => [id, anyTaskRow(ctx, id)]),
        );
        const result = completeTask(ctx, row.id, { cascade: true });
        for (const id of result.completedIds) {
          const before = beforeById.get(id) ?? null;
          const after = anyTaskRow(ctx, id);
          record(id, "status", before?.status ?? "open", after?.status ?? "done");
          record(id, "completedAt", before?.completedAt ?? null, completedAtOf(ctx, id));
          if (before && after) {
            record(id, "remindedAt", before.remindedAt, after.remindedAt);
            record(id, "reminderSeenAt", before.reminderSeenAt, after.reminderSeenAt);
          }
        }
        for (const { sourceId, task: occurrence } of result.spawnedOccurrences) {
          ops.push({ taskId: sourceId, field: "__spawned", from: null, to: occurrence.id });
        }
        continue;
      }
      if (patch.reopen) {
        const before = getTaskRow(ctx, row.id);
        const reopened = reopenTask(ctx, row.id);
        if (before?.status === "done" && reopened.length) {
          record(row.id, "status", "done", "open");
          record(row.id, "completedAt", before.completedAt, null);
        }
        continue;
      }

      const taskPatch: TaskPatch = {};
      const touched: string[] = [];
      const structural: TaskRow[] = [];
      if ((patch.stageId !== undefined || patch.boardId !== undefined) && !row.parentTaskId) {
        for (const id of [row.id, ...taskDescendantIds(ctx, row.id)]) {
          const before = anyTaskRow(ctx, id);
          if (before) structural.push(before);
        }
      }
      if (patch.stageId !== undefined && !row.parentTaskId) {
        taskPatch.stageId = patch.stageId;
        touched.push("stageId");
      }
      if (patchBoardId !== undefined && !row.parentTaskId) {
        taskPatch.boardId = patchBoardId;
        touched.push("boardId");
      }
      if (patch.dueAt !== undefined) {
        taskPatch.dueAt = patch.dueAt;
        touched.push("dueAt");
      }
      if (patch.priority !== undefined) {
        taskPatch.priority = patch.priority;
        touched.push("priority");
      }
      if (patch.recurrence !== undefined) {
        taskPatch.recurrence = patch.recurrence;
        touched.push("recurrence");
      }
      if (patch.remindOffset !== undefined) {
        taskPatch.remindOffset = patch.remindOffset;
        touched.push("remindOffset");
      }
      const dependencyInputPresent =
        patch.dependsOn !== undefined ||
        patch.addDependsOn !== undefined ||
        patch.removeDependsOn !== undefined;
      if (patch.dependsOn !== undefined) taskPatch.dependsOn = patch.dependsOn;
      if (patch.addDependsOn !== undefined) taskPatch.addDependsOn = patch.addDependsOn;
      if (patch.removeDependsOn !== undefined) taskPatch.removeDependsOn = patch.removeDependsOn;

      let nextLabelIds: string[] | null = null;
      const addLabelIds = patch.addLabelIds ?? [];
      const removeLabelIds = patch.removeLabelIds ?? [];
      const movingBoard =
        patchBoardId !== undefined &&
        patchBoardId !== null &&
        !row.parentTaskId &&
        patchBoardId !== row.boardId;
      const originalLabelIds = taskLabelIds(ctx, row.id);
      if (addLabelIds.length || removeLabelIds.length) {
        const oldIds = movingBoard ? [] : originalLabelIds;
        const next = new Set(oldIds);
        for (const id of addLabelIds) next.add(id);
        for (const id of removeLabelIds) next.delete(id);
        const nextIds = [...next].sort();
        record(row.id, "labels", originalLabelIds, nextIds);
        if (JSON.stringify(originalLabelIds) !== JSON.stringify(nextIds)) {
          nextLabelIds = nextIds;
        }
      } else if (movingBoard && originalLabelIds.length) {
        record(row.id, "labels", originalLabelIds, []);
      }

      const structuralLabels = new Map<string, string[]>();
      if (movingBoard) {
        for (const before of structural) {
          const labels = taskLabelIds(ctx, before.id);
          if (labels.length) structuralLabels.set(before.id, labels);
        }
      }

      const beforePropertyValues = movingBoard
        ? new Map(structural.map((before) => [before.id, taskPropertyValuesRaw(ctx, before.id)]))
        : null;
      const dependencyBefore = new Map<string, string[]>();
      if (movingBoard) {
        for (const ownerId of dependencyOwnerIdsTouching(
          ctx,
          structural.map((item) => item.id),
        )) {
          dependencyBefore.set(ownerId, dependencyIds(ctx, ownerId));
        }
      }
      if (dependencyInputPresent && !dependencyBefore.has(row.id)) {
        dependencyBefore.set(row.id, dependencyIds(ctx, row.id));
      }
      let after = row;
      if (Object.keys(taskPatch).length) {
        after = updateTaskInTx(ctx, row.id, taskPatch);
      }
      for (const [ownerId, beforeIds] of dependencyBefore) {
        record(ownerId, "dependsOn", beforeIds, dependencyIds(ctx, ownerId));
      }
      if (nextLabelIds) {
        setTaskLabels(ctx, row.id, nextLabelIds);
        after = requireTaskRow(ctx, row.id);
      }
      if (movingBoard) {
        for (const [taskId, labels] of structuralLabels) {
          if (taskId === row.id) continue;
          record(taskId, "labels", labels, []);
        }
      }
      for (const field of touched) {
        record(
          row.id,
          field,
          (row as Record<string, unknown>)[field],
          (after as Record<string, unknown>)[field],
        );
      }
      for (const field of [
        "dueHasTime",
        "recurrenceDay",
        "remindOffset",
        "recurrence",
        "recurrenceClock",
        "remindedAt",
        "reminderSeenAt",
      ] as const) {
        record(row.id, field, row[field], after[field]);
      }
      for (const before of structural) {
        const nowRow = anyTaskRow(ctx, before.id);
        if (!nowRow) continue;
        record(before.id, "boardId", before.boardId, nowRow.boardId);
        record(before.id, "stageId", before.stageId, nowRow.stageId);
        record(before.id, "position", before.position, nowRow.position);
        if (before.boardId !== nowRow.boardId) {
          ops.push({
            taskId: before.id,
            field: "__board_number",
            from: before.number,
            to: nowRow.number,
          });
        }
      }
      if (beforePropertyValues) {
        for (const before of structural) {
          const oldValues = beforePropertyValues.get(before.id) ?? {};
          const newValues = taskPropertyValuesRaw(ctx, before.id);
          record(before.id, "__properties", oldValues, newValues);
        }
      }
    }
    ctx.db
      .insert(schema.taskBatches)
      .values({ id: batchId, actor: ctx.actor, ops, createdAt: ctx.now().toISOString() })
      .run();
    logActivity(ctx, {
      boardId: rows[0]?.boardId ?? null,
      action: "task.bulk_updated",
      batchId,
      details: {
        patch: patchBoardId === patch.boardId ? patch : { ...patch, boardId: patchBoardId },
        tasks: rows.length,
        subtasks,
      },
    });
    return { batchId, dryRun: false, tasks: rows.length, subtasks };
  });
}

export type BatchUndoResult = {
  undone: boolean;
  tasks: number;
  skipped: string[];
  status: "undone" | "partially_undone" | "already_undone";
};

const INVERSE_FIELDS = new Set([
  "status",
  "completedAt",
  "stageId",
  "boardId",
  "dueAt",
  "dueHasTime",
  "recurrence",
  "recurrenceDay",
  "recurrenceClock",
  "priority",
  "remindOffset",
  "title",
  "notes",
  "position",
  "parentTaskId",
  "remindedAt",
  "reminderSeenAt",
]);

/**
 * Applies a bulk batch's inverse operations, newest first. An operation whose field was edited again
 * after the batch is skipped and reported rather than silently overwritten.
 */
export function undoBatch(ctx: Ctx, batchId: string): BatchUndoResult {
  return tx(ctx, () => {
    const batch = ctx.db.select().from(schema.taskBatches).where(eq(schema.taskBatches.id, batchId)).get();
    if (!batch) throw new ServiceError("not_found", "Batch not found");
    if (batch.undoneAt) return { undone: false, tasks: 0, skipped: [], status: "already_undone" };
    const nowIso = ctx.now().toISOString();
    const skipped: string[] = [];

    const stageRestore = batch.ops.find((op) => op.field === "__stage_restore");
    if (stageRestore && typeof stageRestore.to === "string") {
      const stage = ctx.db
        .select({ id: schema.boardStages.id, deletedAt: schema.boardStages.deletedAt })
        .from(schema.boardStages)
        .where(eq(schema.boardStages.id, stageRestore.taskId))
        .get();
      if (!stage) {
        skipped.push("stage");
      } else if (stage.deletedAt) {
        if (typeof stageRestore.from === "string" && stage.deletedAt !== stageRestore.from) {
          skipped.push("stage");
        } else {
          restoreBatch(ctx, stageRestore.to);
        }
      }
    }

    const tasks = new Set<string>();
    const originalNumbers = new Map<string, number>();
    const reminderOps = new Map<string, BatchOp[]>();
    const boardOpTaskIds = new Set<string>();
    const boardOpByTask = new Map<string, { from: string; to: unknown }>();
    for (const op of batch.ops) {
      if (op.field === "__board_number" && typeof op.from === "number") {
        originalNumbers.set(op.taskId, op.from);
      }
      if (op.field === "boardId" && typeof op.from === "string") {
        boardOpTaskIds.add(op.taskId);
        boardOpByTask.set(op.taskId, { from: op.from, to: op.to });
      }
      if (op.field === "remindedAt" || op.field === "reminderSeenAt") {
        const list = reminderOps.get(op.taskId);
        if (list) list.push(op);
        else reminderOps.set(op.taskId, [op]);
      }
    }
    const deleteBatchIds = new Set<string>();
    for (const op of batch.ops) {
      if (op.field === "__trash_batch" && typeof op.to === "string") deleteBatchIds.add(op.to);
    }
    const undoneDeleteTasks = new Set<string>();
    for (const op of batch.ops) {
      if (op.field !== "__trash_batch" || typeof op.to !== "string") continue;
      const current = anyTaskRow(ctx, op.taskId);
      if (!current?.deletedAt) continue;
      for (const row of ctx.db.select({ id: A.id }).from(A).where(eq(A.deleteBatchId, op.to)).all()) {
        undoneDeleteTasks.add(row.id);
      }
    }
    const reportedSkipped = new Map<string, Set<string>>();
    const skipOp = (field: string, taskId: string) => {
      let seen = reportedSkipped.get(taskId);
      if (!seen) {
        seen = new Set();
        reportedSkipped.set(taskId, seen);
      }
      if (seen.has(field)) return;
      seen.add(field);
      skipped.push(field);
    };

    // Snapshot every field an op compares against before any undo changes the database.
    const rowSnapshot = new Map<string, TaskRow | null>();
    const snapshotRow = (taskId: string): TaskRow | null => {
      if (!rowSnapshot.has(taskId)) rowSnapshot.set(taskId, anyTaskRow(ctx, taskId));
      return rowSnapshot.get(taskId) ?? null;
    };
    for (const op of batch.ops) {
      let parentId = snapshotRow(op.taskId)?.parentTaskId ?? null;
      const seen = new Set<string>();
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        snapshotRow(parentId);
        parentId = snapshotRow(parentId)?.parentTaskId ?? null;
      }
    }
    const labelSnapshot = new Map<string, string[]>();
    const propertySnapshot = new Map<string, Record<string, unknown>>();
    const dependencySnapshot = new Map<string, string[]>();
    for (const op of batch.ops) {
      if (op.field === "labels" && !labelSnapshot.has(op.taskId)) {
        labelSnapshot.set(op.taskId, taskLabelIds(ctx, op.taskId));
      }
      if (op.field === "__properties" && !propertySnapshot.has(op.taskId)) {
        propertySnapshot.set(op.taskId, taskPropertyValuesRaw(ctx, op.taskId));
      }
      if (op.field === "dependsOn" && !dependencySnapshot.has(op.taskId)) {
        dependencySnapshot.set(op.taskId, dependencyIds(ctx, op.taskId));
      }
    }

    const hasBoardOpAncestor = (startParentId: string | null): boolean => {
      let parentId = startParentId;
      const seen = new Set<string>();
      while (parentId && !seen.has(parentId)) {
        if (boardOpTaskIds.has(parentId)) return true;
        seen.add(parentId);
        parentId = snapshotRow(parentId)?.parentTaskId ?? null;
      }
      return false;
    };

    const restoreLabels = (task: TaskRow, labelIds: string[]): void => {
      const before = taskLabelIds(ctx, task.id);
      const after = [...new Set(labelIds)].sort();
      if (before.length === after.length && before.every((id, index) => id === after[index])) return;
      ctx.db.delete(schema.taskLabels).where(eq(schema.taskLabels.taskId, task.id)).run();
      for (const labelId of after) {
        ctx.db.insert(schema.taskLabels).values({ taskId: task.id, labelId }).run();
      }
      ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, task.id)).run();
      emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
      logActivity(ctx, {
        taskId: task.id,
        boardId: task.boardId,
        action: "task.labels_set",
        details: { from: before, to: after },
      });
    };

    const touchingDependencies = (
      taskIds: string[],
    ): Map<string, { taskId: string; dependsOnId: string }> => {
      const out = new Map<string, { taskId: string; dependsOnId: string }>();
      for (const chunk of chunks([...new Set(taskIds)])) {
        if (!chunk.length) continue;
        const rows = ctx.db
          .select({
            taskId: schema.taskDependencies.taskId,
            dependsOnId: schema.taskDependencies.dependsOnId,
          })
          .from(schema.taskDependencies)
          .where(
            or(
              inArray(schema.taskDependencies.taskId, chunk),
              inArray(schema.taskDependencies.dependsOnId, chunk),
            ),
          )
          .all();
        for (const row of rows) out.set(`${row.taskId}>${row.dependsOnId}`, row);
      }
      return out;
    };
    const removedBoardDependencies = new Map<string, { taskId: string; dependsOnId: string }>();
    const movedBackTaskIds = new Set<string>();
    const ancestorSkippedBoards: { taskId: string; from: string }[] = [];
    for (const op of [...batch.ops].reverse()) {
      if (op.field !== "boardId" || typeof op.from !== "string") continue;
      tasks.add(op.taskId);
      const before = snapshotRow(op.taskId);
      if (!before) continue;
      if (hasBoardOpAncestor(before.parentTaskId)) {
        ancestorSkippedBoards.push({ taskId: op.taskId, from: op.from });
        continue;
      }
      if (JSON.stringify(before.boardId ?? null) !== JSON.stringify(op.to ?? null)) {
        skipOp(op.field, op.taskId);
        continue;
      }
      const oldBoard = ctx.db
        .select({ id: schema.boards.id, deletedAt: schema.boards.deletedAt })
        .from(schema.boards)
        .where(eq(schema.boards.id, op.from))
        .get();
      if (!oldBoard || oldBoard.deletedAt) {
        skipOp("boardId", op.taskId);
        continue;
      }
      if (before.parentTaskId) {
        const parent = snapshotRow(before.parentTaskId);
        if (!parent || parent.boardId !== op.from) {
          skipOp(op.field, op.taskId);
          for (const taskId of taskDescendantIds(ctx, op.taskId)) {
            if (boardOpTaskIds.has(taskId)) skipOp(op.field, taskId);
          }
          continue;
        }
      }
      const movedSubtreeIds = [op.taskId, ...taskDescendantIds(ctx, op.taskId)];
      const dependenciesBefore = touchingDependencies(movedSubtreeIds);
      const movedRows = undoBoardMoveInTx(ctx, op.taskId, op.from, {
        originalNumbers,
        recordedIds: boardOpTaskIds,
        nowIso,
      });
      const dependenciesAfter = touchingDependencies(movedSubtreeIds);
      for (const [key, edge] of dependenciesBefore) {
        if (!dependenciesAfter.has(key)) removedBoardDependencies.set(key, edge);
      }
      for (const row of movedRows) {
        tasks.add(row.taskId);
        movedBackTaskIds.add(row.taskId);
        emitChange(ctx, {
          entity: "task",
          id: row.taskId,
          boardId: row.toBoardId,
          action: "updated",
        });
        logActivity(ctx, {
          taskId: row.taskId,
          boardId: row.toBoardId,
          action: "task.updated",
          batchId,
          details: {
            changes: {
              boardId: { from: row.fromBoardId, to: row.toBoardId },
              number: { from: row.fromNumber, to: row.toNumber },
            },
          },
        });
      }
    }

    for (const op of [...batch.ops].reverse()) {
      if (op.field === "boardId") continue;
      if (op.field === "__stage_restore" || op.field === "__board_number") {
        continue;
      }
      tasks.add(op.taskId);

      if (op.field === "__stage_delete_move") {
        const from = op.from as { stageId: string; boardId: string; position: number };
        const to = op.to as { stageId: string; position: number };
        const snap = snapshotRow(op.taskId);
        const current = anyTaskRow(ctx, op.taskId);
        const targetStage = ctx.db
          .select({ id: schema.boardStages.id })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, from.stageId), isNull(schema.boardStages.deletedAt)))
          .get();
        if (
          !snap ||
          !current ||
          snap.deletedAt ||
          snap.boardId !== from.boardId ||
          snap.stageId !== to.stageId ||
          snap.position !== to.position ||
          !targetStage
        ) {
          skipped.push("stageId");
          continue;
        }
        ctx.db
          .update(A)
          .set({ stageId: from.stageId, position: from.position, updatedAt: nowIso })
          .where(eq(A.id, op.taskId))
          .run();
        emitChange(ctx, {
          entity: "task",
          id: op.taskId,
          boardId: current.boardId,
          action: "updated",
        });
        logActivity(ctx, {
          taskId: op.taskId,
          boardId: current.boardId,
          action: "task.updated",
          batchId,
          details: {
            changes: {
              stageId: { from: current.stageId, to: from.stageId },
              position: { from: current.position, to: from.position },
            },
          },
        });
        continue;
      }

      if (op.field === "__trash_batch") {
        const current = anyTaskRow(ctx, op.taskId);
        if (!current?.deletedAt) {
          skipped.push("deletedAt");
          continue;
        }
        if (typeof op.to === "string") restoreBatch(ctx, op.to);
        continue;
      }

      if (op.field === "__spawned") {
        const row = anyTaskRow(ctx, op.taskId);
        if (!row || row.nextTaskId !== op.to) {
          skipped.push("nextTaskId");
          continue;
        }
        if (typeof op.to === "string") {
          const occurrence = getTaskRow(ctx, op.to);
          if (occurrence) {
            if (occurrenceEditedSinceSpawn(ctx, occurrence.id)) {
              skipped.push("nextTaskId");
              continue;
            }
            deleteTask(ctx, occurrence.id);
          }
        }
        ctx.db.update(A).set({ nextTaskId: null, updatedAt: nowIso }).where(eq(A.id, op.taskId)).run();
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: row.boardId, action: "updated" });
        logActivity(ctx, {
          taskId: op.taskId,
          boardId: row.boardId,
          action: "task.updated",
          batchId,
          details: { changes: { nextTaskId: { from: row.nextTaskId, to: null } } },
        });
        continue;
      }

      if (op.field === "__properties") {
        const before = snapshotRow(op.taskId);
        const currentRow = anyTaskRow(ctx, op.taskId);
        if (!before || !currentRow) {
          skipOp("properties", op.taskId);
          continue;
        }
        const boardOp = boardOpByTask.get(op.taskId);
        if (boardOp && currentRow.boardId !== boardOp.from) {
          skipOp("properties", op.taskId);
          continue;
        }
        const currentValues = propertySnapshot.get(op.taskId) ?? {};
        const expected =
          op.to && typeof op.to === "object" && !Array.isArray(op.to)
            ? (op.to as Record<string, unknown>)
            : {};
        if (JSON.stringify(currentValues) !== JSON.stringify(expected)) {
          skipOp("properties", op.taskId);
          continue;
        }
        const rawPrevious =
          op.from && typeof op.from === "object" && !Array.isArray(op.from)
            ? (op.from as Record<string, unknown>)
            : {};
        const previous: Record<string, unknown> = {};
        let droppedProperty = false;
        const previousIds = Object.keys(rawPrevious);
        const defsById = new Map(
          (previousIds.length
            ? ctx.db
                .select()
                .from(schema.boardProperties)
                .where(inArray(schema.boardProperties.id, previousIds))
                .all()
            : []
          ).map((def) => [def.id, def]),
        );
        for (const propertyId of previousIds) {
          const def = defsById.get(propertyId);
          const value = rawPrevious[propertyId];
          if (!def || def.boardId !== currentRow.boardId) {
            droppedProperty = true;
            continue;
          }
          if (value === null || value === undefined) continue;
          if (def.type === "select" && typeof value === "string") {
            if (def.options.some((option) => option.id === value)) previous[propertyId] = value;
            else droppedProperty = true;
          } else if (def.type === "multi_select" && Array.isArray(value)) {
            const kept = value.filter(
              (item) => typeof item === "string" && def.options.some((option) => option.id === item),
            );
            if (kept.length !== value.length) droppedProperty = true;
            if (kept.length) previous[propertyId] = kept;
          } else {
            previous[propertyId] = value;
          }
        }
        replaceTaskPropertyValues(ctx, op.taskId, previous);
        if (droppedProperty) skipOp("properties", op.taskId);
        const changes = describeTaskPropertyChanges(ctx, currentValues, previous);
        ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, op.taskId)).run();
        emitChange(ctx, {
          entity: "task",
          id: op.taskId,
          boardId: currentRow.boardId,
          action: "updated",
        });
        logActivity(ctx, {
          taskId: op.taskId,
          boardId: currentRow.boardId,
          action: "task.updated",
          batchId,
          details: {
            changes: {
              ...(Object.keys(changes).length ? { properties: changes as PropertyChangeMap } : {}),
            },
          },
        });
        continue;
      }

      if (op.field === "dependsOn") {
        const before = snapshotRow(op.taskId);
        const currentRow = anyTaskRow(ctx, op.taskId);
        if (!before || !currentRow) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const boardOp = boardOpByTask.get(op.taskId);
        if (boardOp && currentRow.boardId !== boardOp.from) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const currentIds = dependencySnapshot.get(op.taskId) ?? [];
        const expected = Array.isArray(op.to) ? [...op.to].map(String).sort() : [];
        if (JSON.stringify(currentIds) !== JSON.stringify(expected)) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const from = Array.isArray(op.from) ? op.from.map(String) : [];
        const restored = restoreDependencyIds(ctx, currentRow, from);
        writeDependencyChange(ctx, currentRow, restored, { batchId });
        if (restored.dropped.length) skipOp(op.field, op.taskId);
        continue;
      }

      if (op.field === "labels") {
        const before = snapshotRow(op.taskId);
        const currentRow = anyTaskRow(ctx, op.taskId);
        if (!before || !currentRow) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const boardOp = boardOpByTask.get(op.taskId);
        if (boardOp && currentRow.boardId !== boardOp.from) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const currentLabels = labelSnapshot.get(op.taskId) ?? [];
        const expected = Array.isArray(op.to) ? [...op.to].map(String).sort() : [];
        if (JSON.stringify(currentLabels) !== JSON.stringify(expected)) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const from = Array.isArray(op.from) ? op.from.map(String) : [];
        let targetLabels = from;
        if (from.length) {
          const found = ctx.db
            .select({ id: schema.labels.id, boardId: schema.labels.boardId })
            .from(schema.labels)
            .where(inArray(schema.labels.id, from))
            .all();
          const valid = new Set(
            found.filter((label) => label.boardId === currentRow.boardId).map((label) => label.id),
          );
          targetLabels = from.filter((id) => valid.has(id));
          if (targetLabels.length !== new Set(from).size) skipOp(op.field, op.taskId);
        }
        restoreLabels(currentRow, targetLabels);
        continue;
      }

      const snap = snapshotRow(op.taskId);
      if (!snap) continue;
      if (!INVERSE_FIELDS.has(op.field)) continue;
      if (
        (op.field === "remindedAt" || op.field === "reminderSeenAt") &&
        deleteBatchIds.size > 0 &&
        !undoneDeleteTasks.has(op.taskId)
      ) {
        skipOp(op.field, op.taskId);
        continue;
      }
      const currentValue = (snap as Record<string, unknown>)[op.field];
      if (JSON.stringify(currentValue ?? null) !== JSON.stringify(op.to ?? null)) {
        skipOp(op.field, op.taskId);
        continue;
      }
      const current = anyTaskRow(ctx, op.taskId);
      if (!current) continue;
      if (op.field === "stageId" && typeof op.from === "string") {
        const stage = ctx.db
          .select({ id: schema.boardStages.id, boardId: schema.boardStages.boardId })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, op.from), isNull(schema.boardStages.deletedAt)))
          .get();
        if (!stage || stage.boardId !== current.boardId) {
          skipOp(op.field, op.taskId);
          continue;
        }
      }
      const restoredReminder: Record<string, unknown> = {};
      if (op.field === "dueAt" || op.field === "remindOffset") {
        if (!reminderOps.has(op.taskId) && current.status === "open") {
          const nextDue = op.field === "dueAt" ? (op.from as string | null) : current.dueAt;
          const nextOffset = op.field === "remindOffset" ? (op.from as number | null) : current.remindOffset;
          Object.assign(restoredReminder, reminderStateFor(ctx, nextDue, nextOffset, ctx.now()));
        }
      }
      ctx.db
        .update(A)
        .set({
          [op.field]: op.from,
          ...restoredReminder,
          updatedAt: nowIso,
        } as never)
        .where(eq(A.id, op.taskId))
        .run();
      emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
      logActivity(ctx, {
        taskId: op.taskId,
        boardId: current.boardId,
        action: "task.updated",
        batchId,
        details: { changes: { [op.field]: { from: currentValue, to: op.from } } },
      });
    }

    for (const edge of removedBoardDependencies.values()) {
      const explainedByBatch = batch.ops.some(
        (op) =>
          op.taskId === edge.taskId &&
          op.field === "dependsOn" &&
          Array.isArray(op.to) &&
          op.to.map(String).includes(edge.dependsOnId),
      );
      if (explainedByBatch) continue;
      const present = ctx.db
        .select({ taskId: schema.taskDependencies.taskId })
        .from(schema.taskDependencies)
        .where(
          and(
            eq(schema.taskDependencies.taskId, edge.taskId),
            eq(schema.taskDependencies.dependsOnId, edge.dependsOnId),
          ),
        )
        .get();
      if (!present) skipOp("dependsOn", edge.taskId);
    }

    for (const { taskId, from } of ancestorSkippedBoards) {
      const row = ctx.db.select({ boardId: A.boardId }).from(A).where(eq(A.id, taskId)).get();
      if (row && row.boardId !== from) skipOp("boardId", taskId);
    }

    for (const taskId of movedBackTaskIds) {
      const row = anyTaskRow(ctx, taskId);
      if (!row || row.parentTaskId) continue;
      const stage = row.stageId
        ? ctx.db
            .select({ boardId: schema.boardStages.boardId, deletedAt: schema.boardStages.deletedAt })
            .from(schema.boardStages)
            .where(eq(schema.boardStages.id, row.stageId))
            .get()
        : null;
      if (stage && !stage.deletedAt && stage.boardId === row.boardId) continue;
      const nextStageId = firstStage(ctx, row.boardId)?.id ?? null;
      if (nextStageId === row.stageId) continue;
      ctx.db.update(A).set({ stageId: nextStageId, updatedAt: nowIso }).where(eq(A.id, taskId)).run();
      skipOp("stageId", taskId);
      emitChange(ctx, { entity: "task", id: taskId, boardId: row.boardId, action: "updated" });
      logActivity(ctx, {
        taskId,
        boardId: row.boardId,
        action: "task.updated",
        batchId,
        details: { changes: { stageId: { from: row.stageId, to: nextStageId } } },
      });
    }

    for (const taskId of tasks) {
      const task = ctx.db.select({ id: A.id, boardId: A.boardId }).from(A).where(eq(A.id, taskId)).get();
      if (!task) continue;
      let changed = false;
      const propertyRows = ctx.db
        .select({
          propertyId: schema.taskPropertyValues.propertyId,
          boardId: schema.boardProperties.boardId,
        })
        .from(schema.taskPropertyValues)
        .innerJoin(
          schema.boardProperties,
          eq(schema.boardProperties.id, schema.taskPropertyValues.propertyId),
        )
        .where(eq(schema.taskPropertyValues.taskId, taskId))
        .all();
      const badProperties = propertyRows
        .filter((row) => row.boardId !== task.boardId)
        .map((row) => row.propertyId);
      if (badProperties.length) {
        ctx.db
          .delete(schema.taskPropertyValues)
          .where(
            and(
              eq(schema.taskPropertyValues.taskId, taskId),
              inArray(schema.taskPropertyValues.propertyId, badProperties),
            ),
          )
          .run();
        skipOp("properties", taskId);
        changed = true;
      }
      const labelRows = ctx.db
        .select({ labelId: schema.taskLabels.labelId, boardId: schema.labels.boardId })
        .from(schema.taskLabels)
        .innerJoin(schema.labels, eq(schema.labels.id, schema.taskLabels.labelId))
        .where(eq(schema.taskLabels.taskId, taskId))
        .all();
      const badLabels = labelRows.filter((row) => row.boardId !== task.boardId).map((row) => row.labelId);
      if (badLabels.length) {
        ctx.db
          .delete(schema.taskLabels)
          .where(and(eq(schema.taskLabels.taskId, taskId), inArray(schema.taskLabels.labelId, badLabels)))
          .run();
        skipOp("labels", taskId);
        changed = true;
      }
      if (changed) {
        ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, taskId)).run();
        emitChange(ctx, { entity: "task", id: taskId, boardId: task.boardId, action: "updated" });
      }
    }

    if (movedBackTaskIds.size) {
      for (const chunk of chunks([...tasks])) {
        if (!chunk.length) continue;
        const placeholders = sql.join(
          chunk.map((id) => sql`${id}`),
          sql`, `,
        );
        const badDependencies = ctx.db.all<{ taskId: string; dependsOnId: string }>(sql`
          select d.task_id as taskId, d.depends_on_id as dependsOnId
          from task_dependencies d
          join tasks a on a.id = d.task_id
          join tasks b on b.id = d.depends_on_id
          where a.board_id <> b.board_id
            and (d.task_id in (${placeholders}) or d.depends_on_id in (${placeholders}))
        `);
        for (const edge of badDependencies) {
          ctx.db
            .delete(schema.taskDependencies)
            .where(
              and(
                eq(schema.taskDependencies.taskId, edge.taskId),
                eq(schema.taskDependencies.dependsOnId, edge.dependsOnId),
              ),
            )
            .run();
          skipOp("dependsOn", edge.taskId);
          ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, edge.taskId)).run();
          const owner = ctx.db.select({ boardId: A.boardId }).from(A).where(eq(A.id, edge.taskId)).get();
          if (owner) {
            emitChange(ctx, {
              entity: "task",
              id: edge.taskId,
              boardId: owner.boardId,
              action: "updated",
            });
          }
        }
      }
    }
    ctx.db
      .update(schema.taskBatches)
      .set({ undoneAt: nowIso })
      .where(eq(schema.taskBatches.id, batchId))
      .run();
    logActivity(ctx, {
      action: "task.batch_undone",
      batchId,
      details: { tasks: tasks.size, skipped },
    });
    return {
      undone: true,
      tasks: tasks.size,
      skipped,
      status: skipped.length ? "partially_undone" : "undone",
    };
  });
}
