import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { ServiceError } from "../errors";
import * as schema from "../schema";
import { logActivity } from "./activity";
import { requireActiveBoard, resolveBoardId } from "./boards";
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
import { allocateTaskNumber } from "./taskIdentifiers";
import {
  getTaskRow,
  occurrenceEditedSinceSpawn,
  requireTaskRow,
  resolveTaskId,
  taskDescendantIds,
  taskNumberFree,
} from "./taskRows";
import { deleteTask, type TaskPatch, updateTaskInTx } from "./tasks";
import { batchIdOf, restoreBatch } from "./trash";

const A = schema.tasks;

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
    const recorded = new Set<string>();
    const record = (taskId: string, field: string, from: unknown, to: unknown) => {
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      const key = `${taskId}:${field}`;
      if (recorded.has(key)) return;
      recorded.add(key);
      ops.push({ taskId, field, from, to });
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
        deleteTask(ctx, row.id);
        continue;
      }
      if (patch.complete) {
        const result = completeTask(ctx, row.id, { cascade: true });
        for (const id of result.completedIds) {
          record(id, "status", "open", "done");
          record(id, "completedAt", null, completedAtOf(ctx, id));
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
          const before = getTaskRow(ctx, id);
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
        const nowRow = getTaskRow(ctx, before.id);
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
    for (const op of batch.ops) {
      if (op.field === "__board_number" && typeof op.from === "number") {
        originalNumbers.set(op.taskId, op.from);
      }
      if (op.field === "remindedAt" || op.field === "reminderSeenAt") {
        const list = reminderOps.get(op.taskId);
        if (list) list.push(op);
        else reminderOps.set(op.taskId, [op]);
      }
    }
    for (const op of [...batch.ops].reverse()) {
      if (
        op.field === "__stage_restore" ||
        op.field === "__board_number" ||
        op.field === "remindedAt" ||
        op.field === "reminderSeenAt"
      ) {
        continue;
      }
      tasks.add(op.taskId);

      if (op.field === "__stage_delete_move") {
        const from = op.from as { stageId: string; boardId: string; position: number };
        const to = op.to as { stageId: string; position: number };
        const current = ctx.db.select().from(A).where(eq(A.id, op.taskId)).get();
        const targetStage = ctx.db
          .select({ id: schema.boardStages.id })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, from.stageId), isNull(schema.boardStages.deletedAt)))
          .get();
        if (
          !current ||
          current.deletedAt ||
          current.boardId !== from.boardId ||
          current.stageId !== to.stageId ||
          current.position !== to.position ||
          !targetStage
        ) {
          skipped.push(targetStage ? op.taskId : "stageId");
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
        const current = ctx.db.select().from(A).where(eq(A.id, op.taskId)).get();
        if (!current?.deletedAt) {
          skipped.push(op.field);
          continue;
        }
        if (typeof op.to === "string") restoreBatch(ctx, op.to);
        continue;
      }

      if (op.field === "__spawned") {
        const row = ctx.db.select().from(A).where(eq(A.id, op.taskId)).get();
        if (!row || row.nextTaskId !== op.to) {
          skipped.push(op.field);
          continue;
        }
        if (typeof op.to === "string") {
          const occurrence = getTaskRow(ctx, op.to);
          if (occurrence) {
            if (occurrenceEditedSinceSpawn(ctx, occurrence.id)) {
              skipped.push(op.field);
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
        const currentRow = getTaskRow(ctx, op.taskId);
        if (!currentRow) {
          skipped.push(op.field);
          continue;
        }
        const currentValues = taskPropertyValuesRaw(ctx, op.taskId);
        const expected =
          op.to && typeof op.to === "object" && !Array.isArray(op.to)
            ? (op.to as Record<string, unknown>)
            : {};
        if (JSON.stringify(currentValues) !== JSON.stringify(expected)) {
          skipped.push("properties");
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
          if (!def) {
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
        if (droppedProperty) skipped.push("properties");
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
        const currentRow = getTaskRow(ctx, op.taskId);
        if (!currentRow) {
          skipped.push(op.field);
          continue;
        }
        const currentIds = dependencyIds(ctx, op.taskId);
        const expected = Array.isArray(op.to) ? [...op.to].map(String).sort() : [];
        if (JSON.stringify(currentIds) !== JSON.stringify(expected)) {
          skipped.push(op.field);
          continue;
        }
        const from = Array.isArray(op.from) ? op.from.map(String) : [];
        const restored = restoreDependencyIds(ctx, currentRow, from);
        writeDependencyChange(ctx, currentRow, restored, { batchId });
        if (restored.dropped.length) skipped.push(op.field);
        continue;
      }

      if (op.field === "labels") {
        const currentRow = getTaskRow(ctx, op.taskId);
        if (!currentRow) {
          skipped.push(op.field);
          continue;
        }
        const currentLabels = taskLabelIds(ctx, op.taskId);
        const expected = Array.isArray(op.to) ? [...op.to].map(String).sort() : [];
        if (JSON.stringify(currentLabels) !== JSON.stringify(expected)) {
          skipped.push(op.field);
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
          if (targetLabels.length !== new Set(from).size) skipped.push(op.field);
        }
        setTaskLabels(ctx, op.taskId, targetLabels);
        continue;
      }

      const current = ctx.db.select().from(A).where(eq(A.id, op.taskId)).get();
      if (!current) continue;
      if (!INVERSE_FIELDS.has(op.field)) continue;
      const currentValue = (current as Record<string, unknown>)[op.field];
      if (JSON.stringify(currentValue ?? null) !== JSON.stringify(op.to ?? null)) {
        skipped.push(op.field);
        continue;
      }
      if (op.field === "stageId" && typeof op.from === "string") {
        const stage = ctx.db
          .select({ id: schema.boardStages.id })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, op.from), isNull(schema.boardStages.deletedAt)))
          .get();
        if (!stage) {
          skipped.push(op.field);
          continue;
        }
      }
      if (op.field === "boardId" && typeof op.from === "string") {
        const original = originalNumbers.get(op.taskId);
        const number =
          original !== undefined && taskNumberFree(ctx, op.from, original)
            ? original
            : allocateTaskNumber(ctx, op.from);
        ctx.db
          .update(A)
          .set({ boardId: op.from, number, updatedAt: nowIso })
          .where(eq(A.id, op.taskId))
          .run();
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: op.from, action: "updated" });
        logActivity(ctx, {
          taskId: op.taskId,
          boardId: op.from,
          action: "task.updated",
          batchId,
          details: {
            changes: {
              boardId: { from: current.boardId, to: op.from },
              number: { from: current.number, to: number },
            },
          },
        });
        continue;
      }
      const restoredReminder: Record<string, unknown> = {};
      if (op.field === "dueAt" || op.field === "remindOffset") {
        const saved = reminderOps.get(op.taskId);
        if (saved) {
          for (const reminderOp of saved) {
            const field = reminderOp.field as "remindedAt" | "reminderSeenAt";
            if (JSON.stringify(current[field] ?? null) === JSON.stringify(reminderOp.to ?? null)) {
              restoredReminder[field] = reminderOp.from ?? null;
            }
          }
        } else {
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
