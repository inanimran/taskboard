import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { type Ctx, emitChange, StartOver, snapshot, tx } from "../ctx";
import type { NewRow } from "../workspaceDb";
import { logActivities, logActivity, type PendingActivity } from "./activity";
import { firstStage, requireActiveBoard, resolveBoardId } from "./boards";
import { completeTask, reopenQuestionsAnsweredByCompletion, reopenTask } from "./completion";
import {
  dependencyIds,
  dependencyOwnerIdsTouching,
  restoreDependencyIds,
  writeDependencyChange,
} from "./dependencies";
import { setTaskLabels, taskLabelIds } from "./labels";
import { lockFound } from "./locks";
import { memberRole } from "./memberRole";
import {
  describeTaskPropertyChanges,
  type PropertyChangeMap,
  replaceTaskPropertyValues,
  taskPropertyValuesRaw,
} from "./properties";
import { reminderStateFor } from "./reminders";
import {
  activeUserIds,
  type BatchOp,
  dueColumns,
  dueFieldsOf,
  type TaskPriority,
  type TaskRow,
  validatePriority,
} from "./shared";
import { getStage } from "./stages";
import {
  getTaskRow,
  occurrenceEditedSinceSpawn,
  requireTaskRow,
  resolveTaskId,
  subtreeRepeats,
  taskDescendantIds,
} from "./taskRows";
import {
  boardMoveReach,
  deleteTask,
  type TaskPatch,
  undoBoardMoveInTx,
  updateTaskInTx,
  validateAssignee,
} from "./tasks";
import { batchIdOf, restoreBatch, trashedTaskIds } from "./trash";
import { chunks, insertMany } from "./util";

const A = schema.tasks;

async function anyTaskRow(ctx: Ctx, id: string): Promise<TaskRow | null> {
  const [row] = await ctx.ws.select().from(A).where(eq(A.id, id)).limit(1);
  return row ?? null;
}

export type BulkPatch = {
  complete?: boolean;
  reopen?: boolean;
  stageId?: string | null;
  boardId?: string | null;
  assigneeId?: string | null;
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

async function bulkSubtreeIds(ctx: Ctx, rows: TaskRow[]): Promise<string[]> {
  const roots = new Set(rows.map((r) => r.id));
  const ids = new Set<string>();
  for (const row of rows) {
    for (const id of await taskDescendantIds(ctx, row.id)) {
      if (!roots.has(id)) ids.add(id);
    }
  }
  return [...ids];
}

async function completedAtOf(ctx: Ctx, taskId: string): Promise<string | null> {
  const [row] = await ctx.ws.select({ completedAt: A.completedAt }).from(A).where(eq(A.id, taskId)).limit(1);
  return row?.completedAt ?? null;
}

/**
 * Bulk edit with a dry run. A real run writes a `task_batches` row holding each changed field's
 * previous value, so `undoBatch` can put everything back (including a board move's descendant
 * boards and stage, a completion's spawned occurrence, and labels).
 */
export async function bulkUpdateTasks(
  ctx: Ctx,
  ids: string[],
  patch: BulkPatch,
  opts: { dryRun?: boolean } = {},
): Promise<TaskBulkResult> {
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
  const findRows = async (readCtx: Ctx) => {
    const unique = [...new Set(ids)];
    const rows: TaskRow[] = [];
    const seen = new Set<string>();
    const unknown: string[] = [];
    const byId = new Map<string, TaskRow>();
    for (const chunk of chunks(unique)) {
      if (!chunk.length) continue;
      const found = await readCtx.ws
        .select()
        .from(A)
        .where(and(inArray(A.id, chunk), isNull(A.deletedAt)));
      for (const row of found) byId.set(row.id, row);
    }
    for (const raw of unique) {
      let row = byId.get(raw);
      if (!row) {
        const id = await resolveTaskId(readCtx, raw);
        row = (await getTaskRow(readCtx, id)) ?? undefined;
      }
      if (!row) {
        unknown.push(raw);
        continue;
      }
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
      }
    }
    return { rows, unknown };
  };
  /** Locks the selected tasks and what the edit reaches, before `prepare` reads them to decide. */
  const lock = async (ctx: Ctx): Promise<Set<string>> => {
    const boardId = patch.boardId ? await resolveBoardId(ctx, patch.boardId) : null;
    const selected = (await findRows(ctx)).rows.map((row) => row.id);
    const dependsOn: string[] = [];
    for (const ref of [...(patch.dependsOn ?? []), ...(patch.addDependsOn ?? [])]) {
      dependsOn.push(await resolveTaskId(ctx, ref));
    }
    const changesStructure =
      patch.boardId !== undefined ||
      patch.dependsOn !== undefined ||
      patch.addDependsOn !== undefined ||
      patch.removeDependsOn !== undefined ||
      // The next occurrences are new tasks on the board.
      (patch.complete === true && (await subtreeRepeats(ctx, selected)));
    const find = async () => {
      if (patch.boardId !== undefined) return [...dependsOn, ...(await boardMoveReach(ctx, selected))];
      const below = patch.complete || patch.delete ? await taskDescendantIds(ctx, selected) : [];
      return [...selected, ...dependsOn, ...below];
    };
    // A task that only starts to repeat meanwhile makes `completeTask` start over.
    const locked = await lockFound(ctx, find, {
      board: changesStructure ? "change" : "share",
      boards: boardId ? [boardId] : [],
    });
    // Every completed task may repeat and lock its assignees, so lock them all in id order first.
    if (patch.complete && changesStructure) {
      await activeUserIds(ctx, [
        ...[...locked.values()].flatMap((row) => row.assigneeId ?? []),
        ...(patch.assigneeId ? [patch.assigneeId] : []),
      ]);
    }
    return new Set(locked.keys());
  };
  const prepare = async (readCtx: Ctx, lockAssignee: boolean, lockedIds?: ReadonlySet<string>) => {
    const { rows, unknown } = await findRows(readCtx);
    if (unknown.length) throw new ServiceError("invalid", `ids: unknown task ${unknown.join(", ")}`);
    if (lockedIds) {
      const newlyFound = rows.filter((row) => !lockedIds.has(row.id)).map((row) => row.id);
      if (newlyFound.length) throw new StartOver(newlyFound);
    }
    const assigneeId =
      patch.assigneeId !== undefined
        ? await validateAssignee(readCtx, patch.assigneeId, undefined, { lock: lockAssignee })
        : undefined;
    if (patch.boardId !== undefined || patch.complete) {
      const depthOf = async (row: TaskRow): Promise<number> => {
        let depth = 0;
        let parentId = row.parentTaskId;
        const seen = new Set<string>([row.id]);
        while (parentId && !seen.has(parentId)) {
          seen.add(parentId);
          depth += 1;
          parentId = (await anyTaskRow(readCtx, parentId))?.parentTaskId ?? null;
        }
        return depth;
      };
      const depths = new Map<string, number>();
      for (const row of rows) depths.set(row.id, await depthOf(row));
      rows.sort((a, b) => (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0));
    }
    const patchBoardId =
      patch.boardId === undefined || patch.boardId === null
        ? patch.boardId
        : ((await resolveBoardId(readCtx, patch.boardId)) ?? patch.boardId);
    if (patchBoardId) await requireActiveBoard(readCtx, patchBoardId);
    if (patch.stageId) {
      const stage = await getStage(readCtx, patch.stageId);
      if (!stage) throw new ServiceError("not_found", "Stage not found");
      if (patchBoardId && stage.boardId !== patchBoardId) {
        throw new ServiceError("invalid", "stageId: that stage is not on this board");
      }
    }
    if (patch.priority !== undefined) validatePriority(patch.priority);
    const withSubtasks = Boolean(patch.complete || patch.delete || patchBoardId !== undefined);
    const subtasks = withSubtasks ? (await bulkSubtreeIds(readCtx, rows)).length : 0;
    return { rows, patchBoardId, subtasks, assigneeId };
  };
  if (opts.dryRun) {
    const { rows, subtasks } = await snapshot(ctx, (ctx) => prepare(ctx, false));
    return { batchId: null, dryRun: true, tasks: rows.length, subtasks };
  }

  return await tx(ctx, async (ctx) => {
    const lockedIds = await lock(ctx);
    const { rows, patchBoardId, subtasks, assigneeId } = await prepare(ctx, true, lockedIds);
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
    const preloadedLabels = new Map<string, string[]>();
    const preloadedDependencies = new Map<string, string[]>();
    if (patchBoardId === undefined) {
      const rowIds = rows.map((row) => row.id);
      for (const chunk of chunks(rowIds)) {
        if (!chunk.length) continue;
        const labels = await ctx.ws
          .select({ taskId: schema.taskLabels.taskId, labelId: schema.taskLabels.labelId })
          .from(schema.taskLabels)
          .where(inArray(schema.taskLabels.taskId, chunk));
        for (const label of labels) {
          const list = preloadedLabels.get(label.taskId);
          if (list) list.push(label.labelId);
          else preloadedLabels.set(label.taskId, [label.labelId]);
        }
      }
      for (const list of preloadedLabels.values()) list.sort();
      if (
        patch.dependsOn !== undefined ||
        patch.addDependsOn !== undefined ||
        patch.removeDependsOn !== undefined
      ) {
        for (const chunk of chunks(rowIds)) {
          if (!chunk.length) continue;
          const dependencies = await ctx.ws
            .select({
              taskId: schema.taskDependencies.taskId,
              dependsOnId: schema.taskDependencies.dependsOnId,
            })
            .from(schema.taskDependencies)
            .where(inArray(schema.taskDependencies.taskId, chunk));
          for (const dependency of dependencies) {
            const list = preloadedDependencies.get(dependency.taskId);
            if (list) list.push(dependency.dependsOnId);
            else preloadedDependencies.set(dependency.taskId, [dependency.dependsOnId]);
          }
        }
        for (const list of preloadedDependencies.values()) list.sort();
      }
    }
    const deletedIds = new Set<string>();
    const addLabelIds = patch.addLabelIds ?? [];
    const removeLabelIds = patch.removeLabelIds ?? [];
    const dependencyInputPresent =
      patch.dependsOn !== undefined ||
      patch.addDependsOn !== undefined ||
      patch.removeDependsOn !== undefined;
    const collectTaskActivity = patchBoardId === undefined && !dependencyInputPresent;
    const pendingTaskActivity: PendingActivity[] = [];
    const labelDefsById = new Map<string, { id: string; name: string; boardId: string }>();
    if (patchBoardId === undefined) {
      const needed = new Set<string>([...addLabelIds, ...removeLabelIds]);
      for (const list of preloadedLabels.values()) for (const id of list) needed.add(id);
      for (const chunk of chunks([...needed])) {
        if (!chunk.length) continue;
        const found = await ctx.ws
          .select({ id: schema.labels.id, name: schema.labels.name, boardId: schema.labels.boardId })
          .from(schema.labels)
          .where(inArray(schema.labels.id, chunk));
        for (const label of found) labelDefsById.set(label.id, label);
      }
    }
    const bulkMovingOwners = new Map<string, string[]>();
    const simpleMove = patchBoardId !== undefined && rows.every((row) => !row.parentTaskId);
    const structuralIdsByRow = new Map<string, string[]>();
    const structuralRowsById = new Map<string, TaskRow>();
    const preloadedProperties = new Map<string, Record<string, unknown>>();
    if (simpleMove) {
      const allStructuralIds = new Set<string>();
      for (const row of rows) {
        structuralIdsByRow.set(row.id, [row.id]);
        allStructuralIds.add(row.id);
      }
      if (rows.length) {
        const rootValues = sql.join(
          rows.map((row) => sql`${row.id}::text`),
          sql`, `,
        );
        const descendants = await ctx.ws.execute<{ root: string; id: string }>(
          (workspaceId) => sql`
          with recursive d(root, id) as (
            select t.parent_task_id, t.id
            from tasks t
            where t.workspace_id = ${workspaceId} and t.parent_task_id in (${rootValues})
            union
            select d.root, t.id
            from tasks t join d on t.parent_task_id = d.id
            where t.workspace_id = ${workspaceId}
          )
          select root, id from d order by root collate "C" asc, id collate "C" asc
        `,
        );
        for (const item of descendants.rows) {
          structuralIdsByRow.get(item.root)?.push(item.id);
          allStructuralIds.add(item.id);
        }
      }
      for (const chunk of chunks([...allStructuralIds])) {
        if (!chunk.length) continue;
        for (const item of await ctx.ws.select().from(A).where(inArray(A.id, chunk))) {
          structuralRowsById.set(item.id, item);
        }
        const labels = await ctx.ws
          .select({ taskId: schema.taskLabels.taskId, labelId: schema.taskLabels.labelId })
          .from(schema.taskLabels)
          .where(inArray(schema.taskLabels.taskId, chunk));
        for (const label of labels) {
          const list = preloadedLabels.get(label.taskId);
          if (list) list.push(label.labelId);
          else preloadedLabels.set(label.taskId, [label.labelId]);
        }
        const propertyRows = await ctx.ws
          .select({
            taskId: schema.taskPropertyValues.taskId,
            propertyId: schema.taskPropertyValues.propertyId,
            value: schema.taskPropertyValues.value,
          })
          .from(schema.taskPropertyValues)
          .where(inArray(schema.taskPropertyValues.taskId, chunk))
          .orderBy(
            sql`${schema.taskPropertyValues.taskId} collate "C" asc`,
            sql`${schema.taskPropertyValues.propertyId} collate "C" asc`,
          );
        for (const property of propertyRows) {
          let map = preloadedProperties.get(property.taskId);
          if (!map) {
            map = {};
            preloadedProperties.set(property.taskId, map);
          }
          map[property.propertyId] = property.value;
        }
      }
      for (const list of preloadedLabels.values()) list.sort();
      const structuralIdList = [...allStructuralIds];
      const touchingEdges: Array<{ taskId: string; dependsOnId: string }> = [];
      for (const chunk of chunks(structuralIdList)) {
        if (!chunk.length) continue;
        const edges = await ctx.ws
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
          .orderBy(
            sql`${schema.taskDependencies.taskId} collate "C" asc`,
            sql`${schema.taskDependencies.dependsOnId} collate "C" asc`,
          );
        touchingEdges.push(...edges);
      }
      const ownerIds = new Set(touchingEdges.map((edge) => edge.taskId));
      const allEdges: Array<{ taskId: string; dependsOnId: string }> = [];
      for (const chunk of chunks([...ownerIds])) {
        if (!chunk.length) continue;
        const edges = await ctx.ws
          .select({
            taskId: schema.taskDependencies.taskId,
            dependsOnId: schema.taskDependencies.dependsOnId,
          })
          .from(schema.taskDependencies)
          .where(inArray(schema.taskDependencies.taskId, chunk))
          .orderBy(
            sql`${schema.taskDependencies.taskId} collate "C" asc`,
            sql`${schema.taskDependencies.dependsOnId} collate "C" asc`,
          );
        allEdges.push(...edges);
      }
      for (const edge of allEdges) {
        const list = preloadedDependencies.get(edge.taskId);
        if (list) list.push(edge.dependsOnId);
        else preloadedDependencies.set(edge.taskId, [edge.dependsOnId]);
      }
      for (const row of rows) {
        const ids = structuralIdsByRow.get(row.id) ?? [];
        const set = new Set(ids);
        const owners = new Set<string>();
        for (const edge of touchingEdges) {
          if (set.has(edge.taskId) || set.has(edge.dependsOnId)) owners.add(edge.taskId);
        }
        bulkMovingOwners.set(row.id, [...owners]);
      }
    }
    const pendingLabelDeletes: string[] = [];
    const pendingLabelRows: NewRow<typeof schema.taskLabels>[] = [];
    const pendingLabelUpdates: Array<{ taskId: string; updatedAt: string }> = [];
    const pendingPropertyOps: Array<{
      op: BatchOp;
      taskId: string;
      from: Record<string, unknown>;
      structuralIds: string[];
    }> = [];
    for (const row of rows) {
      if (deletedIds.has(row.id)) continue;
      if (patch.delete) {
        ops.push({
          taskId: row.id,
          field: "__trash_batch",
          from: null,
          to: batchIdOf("task", row.id),
        });
        const descendantIds = await taskDescendantIds(ctx, row.id);
        const allIds = [row.id, ...descendantIds];
        const beforeById = new Map<string, TaskRow>();
        for (const chunk of chunks(allIds)) {
          if (!chunk.length) continue;
          for (const item of await ctx.ws.select().from(A).where(inArray(A.id, chunk))) {
            beforeById.set(item.id, item);
          }
        }
        await deleteTask(ctx, row.id);
        const afterById = new Map<string, TaskRow>();
        for (const chunk of chunks(allIds)) {
          if (!chunk.length) continue;
          for (const item of await ctx.ws.select().from(A).where(inArray(A.id, chunk))) {
            afterById.set(item.id, item);
          }
        }
        for (const id of allIds) deletedIds.add(id);
        for (const id of allIds) {
          const before = beforeById.get(id);
          const after = afterById.get(id);
          if (!before || !after) continue;
          record(id, "remindedAt", before.remindedAt, after.remindedAt);
          record(id, "reminderSeenAt", before.reminderSeenAt, after.reminderSeenAt);
        }
        continue;
      }
      if (patch.complete) {
        if ((await anyTaskRow(ctx, row.id))?.status !== "open") continue;
        const beforeById = new Map<string, TaskRow | null>();
        for (const id of [row.id, ...(await taskDescendantIds(ctx, row.id))]) {
          beforeById.set(id, await anyTaskRow(ctx, id));
        }
        const result = await completeTask(ctx, row.id, { cascade: true });
        for (const id of result.completedIds) {
          const before = beforeById.get(id) ?? null;
          const after = await anyTaskRow(ctx, id);
          record(id, "status", before?.status ?? "open", after?.status ?? "done");
          record(id, "completedAt", before?.completedAt ?? null, await completedAtOf(ctx, id));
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
        const before = await getTaskRow(ctx, row.id);
        const reopened = await reopenTask(ctx, row.id);
        if (before?.status === "done" && reopened.length) {
          record(row.id, "status", "done", "open");
          record(row.id, "completedAt", before.completedAt, null);
        }
        continue;
      }

      const taskPatch: TaskPatch = {};
      const touched: string[] = [];
      const structural: TaskRow[] = [];
      if (simpleMove && !row.parentTaskId) {
        for (const id of structuralIdsByRow.get(row.id) ?? []) {
          const before = structuralRowsById.get(id);
          if (before) structural.push(before);
        }
      } else if ((patch.stageId !== undefined || patch.boardId !== undefined) && !row.parentTaskId) {
        for (const id of [row.id, ...(await taskDescendantIds(ctx, row.id))]) {
          const before = await anyTaskRow(ctx, id);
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
      if (assigneeId !== undefined) {
        taskPatch.assigneeId = assigneeId;
        touched.push("assigneeId");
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
      if (patch.dependsOn !== undefined) taskPatch.dependsOn = patch.dependsOn;
      if (patch.addDependsOn !== undefined) taskPatch.addDependsOn = patch.addDependsOn;
      if (patch.removeDependsOn !== undefined) taskPatch.removeDependsOn = patch.removeDependsOn;

      let nextLabelIds: string[] | null = null;
      const movingBoard =
        patchBoardId !== undefined &&
        patchBoardId !== null &&
        !row.parentTaskId &&
        patchBoardId !== row.boardId;
      const originalLabelIds =
        patchBoardId === undefined || simpleMove
          ? (preloadedLabels.get(row.id) ?? [])
          : await taskLabelIds(ctx, row.id);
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
          const labels = simpleMove
            ? (preloadedLabels.get(before.id) ?? [])
            : await taskLabelIds(ctx, before.id);
          if (labels.length) structuralLabels.set(before.id, labels);
        }
      }

      let beforePropertyValues: Map<string, Record<string, unknown>> | null = null;
      if (movingBoard) {
        beforePropertyValues = new Map();
        for (const before of structural) {
          beforePropertyValues.set(
            before.id,
            simpleMove
              ? (preloadedProperties.get(before.id) ?? {})
              : await taskPropertyValuesRaw(ctx, before.id),
          );
        }
      }
      const dependencyBefore = new Map<string, string[]>();
      if (movingBoard) {
        const ownerIds = simpleMove
          ? (bulkMovingOwners.get(row.id) ?? [])
          : await dependencyOwnerIdsTouching(
              ctx,
              structural.map((item) => item.id),
            );
        for (const ownerId of ownerIds) {
          dependencyBefore.set(
            ownerId,
            simpleMove ? (preloadedDependencies.get(ownerId) ?? []) : await dependencyIds(ctx, ownerId),
          );
        }
      }
      if (dependencyInputPresent && !dependencyBefore.has(row.id)) {
        dependencyBefore.set(
          row.id,
          patchBoardId === undefined || simpleMove
            ? (preloadedDependencies.get(row.id) ?? [])
            : await dependencyIds(ctx, row.id),
        );
      }
      let after = row;
      if (Object.keys(taskPatch).length) {
        after = await updateTaskInTx(ctx, row.id, taskPatch, {
          ...(patchBoardId === undefined || !row.parentTaskId ? { before: row } : {}),
          ...(collectTaskActivity ? { collectActivity: pendingTaskActivity } : {}),
          ...(assigneeId !== undefined ? { assigneeChecked: true } : {}),
        });
      }
      for (const [ownerId, beforeIds] of dependencyBefore) {
        record(ownerId, "dependsOn", beforeIds, await dependencyIds(ctx, ownerId));
      }
      if (nextLabelIds) {
        if (patchBoardId === undefined) {
          const wanted = [...new Set(nextLabelIds)];
          const missing = wanted.filter((labelId) => !labelDefsById.has(labelId));
          if (missing.length) {
            throw new ServiceError("not_found", `labels: unknown label ${missing.join(", ")}`);
          }
          const foreign = wanted
            .map((labelId) => labelDefsById.get(labelId))
            .filter((label): label is { id: string; name: string; boardId: string } => Boolean(label))
            .filter((label) => label.boardId !== row.boardId);
          if (foreign.length) {
            throw new ServiceError(
              "invalid",
              `labels: ${foreign.map((label) => label.name).join(", ")} belong${foreign.length === 1 ? "s" : ""} to another board`,
            );
          }
          const labelNow = ctx.now().toISOString();
          pendingLabelDeletes.push(row.id);
          for (const labelId of nextLabelIds) pendingLabelRows.push({ taskId: row.id, labelId });
          pendingLabelUpdates.push({ taskId: row.id, updatedAt: labelNow });
          emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "updated" });
          const refs = (ids: string[]) =>
            ids.map((id) => ({
              id,
              name: labelDefsById.get(id)?.name ?? id,
            }));
          const entry = {
            taskId: row.id,
            boardId: row.boardId,
            action: "task.labels_set",
            details: {
              from: originalLabelIds,
              to: nextLabelIds,
              fromLabels: refs(originalLabelIds),
              toLabels: refs(nextLabelIds),
            },
          };
          if (collectTaskActivity) pendingTaskActivity.push({ ...entry, id: randomUUID() });
          else await logActivity(ctx, entry);
          after = { ...after, updatedAt: labelNow } as TaskRow;
        } else {
          await setTaskLabels(ctx, row.id, nextLabelIds);
          after = await requireTaskRow(ctx, row.id);
        }
      }
      if (movingBoard) {
        for (const [taskId, labels] of structuralLabels) {
          if (taskId === row.id) continue;
          record(taskId, "labels", labels, []);
        }
      }
      for (const field of touched) {
        if (field === "dueAt") {
          record(row.id, "dueAt", dueFieldsOf(row).dueAt, dueFieldsOf(after).dueAt);
        } else {
          record(
            row.id,
            field,
            (row as Record<string, unknown>)[field],
            (after as Record<string, unknown>)[field],
          );
        }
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
        if (field === "dueHasTime") {
          record(row.id, field, dueFieldsOf(row).dueHasTime, dueFieldsOf(after).dueHasTime);
        } else {
          record(row.id, field, row[field], after[field]);
        }
      }
      const nowStructuralRows = new Map<string, TaskRow>();
      if (simpleMove) {
        for (const before of structural) {
          if (before.id === row.id) nowStructuralRows.set(before.id, after);
        }
        const missingIds = structural.filter((before) => before.id !== row.id).map((before) => before.id);
        for (const chunk of chunks(missingIds)) {
          if (!chunk.length) continue;
          for (const item of await ctx.ws.select().from(A).where(inArray(A.id, chunk))) {
            nowStructuralRows.set(item.id, item);
          }
        }
      }
      for (const before of structural) {
        const nowRow = simpleMove ? nowStructuralRows.get(before.id) : await anyTaskRow(ctx, before.id);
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
        if (simpleMove) {
          for (const before of structural) {
            const oldValues = beforePropertyValues.get(before.id) ?? {};
            const op: BatchOp = {
              taskId: before.id,
              field: "__properties",
              from: oldValues,
              to: undefined,
            };
            ops.push(op);
            recorded.set(`${before.id}:__properties`, op);
            pendingPropertyOps.push({
              op,
              taskId: before.id,
              from: oldValues,
              structuralIds: structural.map((item) => item.id),
            });
          }
        } else {
          for (const before of structural) {
            const oldValues = beforePropertyValues.get(before.id) ?? {};
            const newValues = await taskPropertyValuesRaw(ctx, before.id);
            record(before.id, "__properties", oldValues, newValues);
          }
        }
      }
    }
    if (pendingPropertyOps.length) {
      const ids = [...new Set(pendingPropertyOps.flatMap((item) => item.structuralIds))];
      const valuesByTask = new Map<string, Record<string, unknown>>();
      for (const chunk of chunks(ids)) {
        if (!chunk.length) continue;
        const rows = await ctx.ws
          .select({
            taskId: schema.taskPropertyValues.taskId,
            propertyId: schema.taskPropertyValues.propertyId,
            value: schema.taskPropertyValues.value,
          })
          .from(schema.taskPropertyValues)
          .where(inArray(schema.taskPropertyValues.taskId, chunk))
          .orderBy(
            sql`${schema.taskPropertyValues.taskId} collate "C" asc`,
            sql`${schema.taskPropertyValues.propertyId} collate "C" asc`,
          );
        for (const property of rows) {
          let map = valuesByTask.get(property.taskId);
          if (!map) {
            map = {};
            valuesByTask.set(property.taskId, map);
          }
          map[property.propertyId] = property.value;
        }
      }
      for (const item of pendingPropertyOps) {
        const newValues = valuesByTask.get(item.taskId) ?? {};
        if (JSON.stringify(item.from) === JSON.stringify(newValues)) {
          const index = ops.indexOf(item.op);
          if (index >= 0) ops.splice(index, 1);
          recorded.delete(`${item.taskId}:__properties`);
        } else {
          item.op.to = newValues;
        }
      }
    }
    if (pendingLabelDeletes.length) {
      await ctx.ws.delete(schema.taskLabels).where(inArray(schema.taskLabels.taskId, pendingLabelDeletes));
    }
    await insertMany(ctx, schema.taskLabels, pendingLabelRows);
    for (const chunk of chunks(pendingLabelUpdates, 5000)) {
      if (!chunk.length) continue;
      const values = sql.join(
        chunk.map((item) => sql`(${item.taskId}::text, ${item.updatedAt}::timestamptz)`),
        sql`, `,
      );
      await ctx.ws.execute(
        (workspaceId) => sql`
        update tasks as t
        set updated_at = v.updated_at
        from (values ${values}) as v(task_id, updated_at)
        where t.workspace_id = ${workspaceId} and t.id = v.task_id
      `,
      );
    }
    if (pendingTaskActivity.length) await logActivities(ctx, pendingTaskActivity);
    await ctx.ws
      .insert(schema.taskBatches)
      .values({ id: batchId, actor: ctx.actor, userId: ctx.userId, ops, createdAt: ctx.now().toISOString() });
    await logActivity(ctx, {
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

/** Ops whose undo changes more than the task's own fields. */
const STRUCTURE_FIELDS = new Set([
  "boardId",
  "dependsOn",
  "__trash_batch",
  "__stage_restore",
  "__stage_delete_move",
]);

/**
 * Locks a batch and everything its undo reads or changes, and returns the batch. It comes before the
 * boards because nothing but another undo of the same batch ever waits for it.
 */
async function lockForUndo(ctx: Ctx, batchId: string) {
  const [batch] = await ctx.ws
    .select()
    .from(schema.taskBatches)
    .where(eq(schema.taskBatches.id, batchId))
    .for("update");
  if (!batch) throw new ServiceError("not_found", "Batch not found");
  const { ops } = batch;
  const isId = (value: unknown): value is string => typeof value === "string";
  const taskIds = [...new Set(ops.map((op) => op.taskId))];
  const moved = ops.filter((op) => op.field === "boardId");
  const spawnedIds = ops.flatMap((op) => (op.field === "__spawned" && isId(op.to) ? [op.to] : []));
  const boards = moved.map((op) => op.from).filter(isId);
  for (const op of ops) {
    if (op.field !== "__stage_restore") continue;
    const [stage] = await ctx.ws
      .select({ boardId: schema.boardStages.boardId })
      .from(schema.boardStages)
      .where(eq(schema.boardStages.id, op.taskId));
    if (stage) boards.push(stage.boardId);
  }
  const movedIds = moved.map((op) => op.taskId);
  const trashIds = ops.flatMap((op) => (op.field === "__trash_batch" && isId(op.to) ? [op.to] : []));
  const find = async () => [
    ...taskIds,
    ...(await trashedTaskIds(ctx, trashIds)),
    ...spawnedIds,
    ...(await taskDescendantIds(ctx, spawnedIds)),
    ...(await boardMoveReach(ctx, movedIds)),
  ];
  const board = ops.some((op) => STRUCTURE_FIELDS.has(op.field)) ? "change" : "share";
  await lockFound(ctx, find, { board, boards });
  return batch;
}

/**
 * Applies a bulk batch's inverse operations, newest first. An operation whose field was edited again
 * after the batch is skipped and reported rather than silently overwritten.
 */
export async function undoBatch(ctx: Ctx, batchId: string): Promise<BatchUndoResult> {
  return await tx(ctx, async (ctx) => {
    const batch = await lockForUndo(ctx, batchId);
    if (batch.undoneAt) return { undone: false, tasks: 0, skipped: [], status: "already_undone" };
    const nowIso = ctx.now().toISOString();
    const skipped: string[] = [];

    const stageRestore = batch.ops.find((op) => op.field === "__stage_restore");
    if (stageRestore && typeof stageRestore.to === "string") {
      const [stage] = await ctx.ws
        .select({ id: schema.boardStages.id, deletedAt: schema.boardStages.deletedAt })
        .from(schema.boardStages)
        .where(eq(schema.boardStages.id, stageRestore.taskId))
        .limit(1);
      if (!stage) {
        skipped.push("stage");
      } else if (stage.deletedAt) {
        if (typeof stageRestore.from === "string" && stage.deletedAt !== stageRestore.from) {
          skipped.push("stage");
        } else {
          await restoreBatch(ctx, stageRestore.to);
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
    // Nobody who gets a task back here is turned off or removed before it is written.
    await activeUserIds(
      ctx,
      batch.ops.flatMap((op) => (op.field === "assigneeId" && typeof op.from === "string" ? [op.from] : [])),
    );
    const deleteBatchIds = new Set<string>();
    for (const op of batch.ops) {
      if (op.field === "__trash_batch" && typeof op.to === "string") deleteBatchIds.add(op.to);
    }
    const undoneDeleteTasks = new Set<string>();
    for (const op of batch.ops) {
      if (op.field !== "__trash_batch" || typeof op.to !== "string") continue;
      const current = await anyTaskRow(ctx, op.taskId);
      if (!current?.deletedAt) continue;
      for (const row of await ctx.ws.select({ id: A.id }).from(A).where(eq(A.deleteBatchId, op.to))) {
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
    const snapshotRow = async (taskId: string): Promise<TaskRow | null> => {
      if (!rowSnapshot.has(taskId)) rowSnapshot.set(taskId, await anyTaskRow(ctx, taskId));
      return rowSnapshot.get(taskId) ?? null;
    };
    for (const op of batch.ops) {
      let parentId = (await snapshotRow(op.taskId))?.parentTaskId ?? null;
      const seen = new Set<string>();
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        await snapshotRow(parentId);
        parentId = (await snapshotRow(parentId))?.parentTaskId ?? null;
      }
    }
    const completionOps = (taskId: string) => ({
      statusOp: batch.ops.find((item) => item.taskId === taskId && item.field === "status"),
      completedAtOp: batch.ops.find((item) => item.taskId === taskId && item.field === "completedAt"),
    });
    const completionMatches = (snap: TaskRow, taskId: string): boolean => {
      const { statusOp, completedAtOp } = completionOps(taskId);
      const statusValid =
        statusOp === undefined || JSON.stringify(snap.status ?? null) === JSON.stringify(statusOp.to ?? null);
      const completedAtValid =
        completedAtOp === undefined ||
        JSON.stringify(snap.completedAt ?? null) === JSON.stringify(completedAtOp.to ?? null);
      return statusValid && completedAtValid;
    };
    const labelSnapshot = new Map<string, string[]>();
    const propertySnapshot = new Map<string, Record<string, unknown>>();
    const dependencySnapshot = new Map<string, string[]>();
    for (const op of batch.ops) {
      if (op.field === "labels" && !labelSnapshot.has(op.taskId)) {
        labelSnapshot.set(op.taskId, await taskLabelIds(ctx, op.taskId));
      }
      if (op.field === "__properties" && !propertySnapshot.has(op.taskId)) {
        propertySnapshot.set(op.taskId, await taskPropertyValuesRaw(ctx, op.taskId));
      }
      if (op.field === "dependsOn" && !dependencySnapshot.has(op.taskId)) {
        dependencySnapshot.set(op.taskId, await dependencyIds(ctx, op.taskId));
      }
    }

    const hasBoardOpAncestor = async (startParentId: string | null): Promise<boolean> => {
      let parentId = startParentId;
      const seen = new Set<string>();
      while (parentId && !seen.has(parentId)) {
        if (boardOpTaskIds.has(parentId)) return true;
        seen.add(parentId);
        parentId = (await snapshotRow(parentId))?.parentTaskId ?? null;
      }
      return false;
    };

    const restoreLabels = async (task: TaskRow, labelIds: string[]): Promise<void> => {
      const before = await taskLabelIds(ctx, task.id);
      const after = [...new Set(labelIds)].sort();
      if (before.length === after.length && before.every((id, index) => id === after[index])) return;
      await ctx.ws.delete(schema.taskLabels).where(eq(schema.taskLabels.taskId, task.id));
      for (const labelId of after) {
        await ctx.ws.insert(schema.taskLabels).values({ taskId: task.id, labelId });
      }
      await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, task.id));
      emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
      await logActivity(ctx, {
        taskId: task.id,
        boardId: task.boardId,
        action: "task.labels_set",
        details: { from: before, to: after },
      });
    };

    const touchingDependencies = async (
      taskIds: string[],
    ): Promise<Map<string, { taskId: string; dependsOnId: string }>> => {
      const out = new Map<string, { taskId: string; dependsOnId: string }>();
      for (const chunk of chunks([...new Set(taskIds)])) {
        if (!chunk.length) continue;
        const rows = await ctx.ws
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
          );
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
      const before = await snapshotRow(op.taskId);
      if (!before) continue;
      if (await hasBoardOpAncestor(before.parentTaskId)) {
        ancestorSkippedBoards.push({ taskId: op.taskId, from: op.from });
        continue;
      }
      if (JSON.stringify(before.boardId ?? null) !== JSON.stringify(op.to ?? null)) {
        skipOp(op.field, op.taskId);
        continue;
      }
      const [oldBoard] = await ctx.ws
        .select({ id: schema.boards.id, deletedAt: schema.boards.deletedAt })
        .from(schema.boards)
        .where(eq(schema.boards.id, op.from))
        .limit(1);
      if (!oldBoard || oldBoard.deletedAt) {
        skipOp("boardId", op.taskId);
        continue;
      }
      if (before.parentTaskId) {
        const parent = await snapshotRow(before.parentTaskId);
        if (!parent || parent.boardId !== op.from) {
          skipOp(op.field, op.taskId);
          for (const taskId of await taskDescendantIds(ctx, op.taskId)) {
            if (boardOpTaskIds.has(taskId)) skipOp(op.field, taskId);
          }
          continue;
        }
      }
      const movedSubtreeIds = [op.taskId, ...(await taskDescendantIds(ctx, op.taskId))];
      const dependenciesBefore = await touchingDependencies(movedSubtreeIds);
      const fromHere = [...originalNumbers].filter(([id]) => boardOpByTask.get(id)?.from === op.from);
      const movedRows = await undoBoardMoveInTx(ctx, op.taskId, op.from, {
        originalNumbers: new Map(fromHere),
        recordedIds: boardOpTaskIds,
        nowIso,
      });
      const dependenciesAfter = await touchingDependencies(movedSubtreeIds);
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
        await logActivity(ctx, {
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
        const snap = await snapshotRow(op.taskId);
        const current = await anyTaskRow(ctx, op.taskId);
        const [targetStage] = await ctx.ws
          .select({ id: schema.boardStages.id })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, from.stageId), isNull(schema.boardStages.deletedAt)))
          .limit(1);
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
        await ctx.ws
          .update(A)
          .set({ stageId: from.stageId, position: from.position, updatedAt: nowIso })
          .where(eq(A.id, op.taskId));
        emitChange(ctx, {
          entity: "task",
          id: op.taskId,
          boardId: current.boardId,
          action: "updated",
        });
        await logActivity(ctx, {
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
        const current = await anyTaskRow(ctx, op.taskId);
        if (!current?.deletedAt) {
          skipped.push("deletedAt");
          continue;
        }
        if (typeof op.to === "string") await restoreBatch(ctx, op.to);
        continue;
      }

      if (op.field === "__spawned") {
        const row = await anyTaskRow(ctx, op.taskId);
        const snap = await snapshotRow(op.taskId);
        if (!row || row.nextTaskId !== op.to || !snap || !completionMatches(snap, op.taskId)) {
          skipped.push("nextTaskId");
          continue;
        }
        if (typeof op.to === "string") {
          const occurrence = await getTaskRow(ctx, op.to);
          if (occurrence) {
            if (await occurrenceEditedSinceSpawn(ctx, occurrence.id)) {
              skipped.push("nextTaskId");
              continue;
            }
            await deleteTask(ctx, occurrence.id);
          }
        }
        await ctx.ws.update(A).set({ nextTaskId: null, updatedAt: nowIso }).where(eq(A.id, op.taskId));
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: row.boardId, action: "updated" });
        await logActivity(ctx, {
          taskId: op.taskId,
          boardId: row.boardId,
          action: "task.updated",
          batchId,
          details: { changes: { nextTaskId: { from: row.nextTaskId, to: null } } },
        });
        continue;
      }

      if (op.field === "__properties") {
        const before = await snapshotRow(op.taskId);
        const currentRow = await anyTaskRow(ctx, op.taskId);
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
            ? await ctx.ws
                .select()
                .from(schema.boardProperties)
                .where(inArray(schema.boardProperties.id, previousIds))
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
        await replaceTaskPropertyValues(ctx, op.taskId, previous);
        if (droppedProperty) skipOp("properties", op.taskId);
        const changes = await describeTaskPropertyChanges(ctx, currentValues, previous);
        await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, op.taskId));
        emitChange(ctx, {
          entity: "task",
          id: op.taskId,
          boardId: currentRow.boardId,
          action: "updated",
        });
        await logActivity(ctx, {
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
        const before = await snapshotRow(op.taskId);
        const currentRow = await anyTaskRow(ctx, op.taskId);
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
        const restored = await restoreDependencyIds(ctx, currentRow, from);
        await writeDependencyChange(ctx, currentRow, restored, { batchId });
        if (restored.dropped.length) skipOp(op.field, op.taskId);
        continue;
      }

      if (op.field === "labels") {
        const before = await snapshotRow(op.taskId);
        const currentRow = await anyTaskRow(ctx, op.taskId);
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
          const found = await ctx.ws
            .select({ id: schema.labels.id, boardId: schema.labels.boardId })
            .from(schema.labels)
            .where(inArray(schema.labels.id, from));
          const valid = new Set(
            found.filter((label) => label.boardId === currentRow.boardId).map((label) => label.id),
          );
          targetLabels = from.filter((id) => valid.has(id));
          if (targetLabels.length !== new Set(from).size) skipOp(op.field, op.taskId);
        }
        await restoreLabels(currentRow, targetLabels);
        continue;
      }

      if (op.field === "dueAt" || op.field === "dueHasTime") {
        const snap = await snapshotRow(op.taskId);
        if (!snap) continue;
        const snapDue = dueFieldsOf(snap);
        const dueAtOp = batch.ops.find((item) => item.taskId === op.taskId && item.field === "dueAt");
        const hasTimeOp = batch.ops.find((item) => item.taskId === op.taskId && item.field === "dueHasTime");
        const dueAtValid =
          dueAtOp === undefined ||
          JSON.stringify(snapDue.dueAt ?? null) === JSON.stringify(dueAtOp.to ?? null);
        const hasTimeValid =
          hasTimeOp === undefined ||
          JSON.stringify(snapDue.dueHasTime ?? null) === JSON.stringify(hasTimeOp.to ?? null);
        if (!dueAtValid || !hasTimeValid) {
          for (const pairOp of [...batch.ops].reverse()) {
            if (pairOp.taskId === op.taskId && (pairOp.field === "dueAt" || pairOp.field === "dueHasTime")) {
              skipOp(pairOp.field, op.taskId);
            }
          }
          continue;
        }
        const expected = op.field === "dueAt" ? snapDue.dueAt : snapDue.dueHasTime;
        const current = await anyTaskRow(ctx, op.taskId);
        if (!current) continue;
        const targetDueAt = dueAtOp ? (dueAtOp.from as string | null) : snapDue.dueAt;
        const targetHasTime = hasTimeOp ? Boolean(hasTimeOp.from) : snapDue.dueHasTime;
        const restoredReminder: Record<string, unknown> = {};
        if (op.field === "dueAt" && !reminderOps.has(op.taskId) && current.status === "open") {
          Object.assign(
            restoredReminder,
            reminderStateFor(ctx, targetDueAt, current.remindOffset, ctx.now()),
          );
        }
        await ctx.ws
          .update(A)
          .set({
            ...dueColumns(targetDueAt, targetHasTime),
            ...restoredReminder,
            updatedAt: nowIso,
          })
          .where(eq(A.id, op.taskId));
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
        await logActivity(ctx, {
          taskId: op.taskId,
          boardId: current.boardId,
          action: "task.updated",
          batchId,
          details: { changes: { [op.field]: { from: expected, to: op.from } } },
        });
        continue;
      }

      if (op.field === "status" || op.field === "completedAt") {
        const snap = await snapshotRow(op.taskId);
        if (!snap) continue;
        const { statusOp, completedAtOp } = completionOps(op.taskId);
        if (!completionMatches(snap, op.taskId)) {
          for (const pairOp of [...batch.ops].reverse()) {
            if (
              pairOp.taskId === op.taskId &&
              (pairOp.field === "status" || pairOp.field === "completedAt")
            ) {
              skipOp(pairOp.field, op.taskId);
            }
          }
          continue;
        }
        const expected = op.field === "status" ? snap.status : snap.completedAt;
        const current = await anyTaskRow(ctx, op.taskId);
        if (!current) continue;
        const targetStatus = statusOp ? (statusOp.from as "open" | "done") : snap.status;
        const targetCompletedAt = completedAtOp ? (completedAtOp.from as string | null) : snap.completedAt;
        if (targetStatus === "open" && snap.status === "done") {
          await reopenQuestionsAnsweredByCompletion(ctx, [{ id: op.taskId, completedAt: snap.completedAt }]);
        }
        await ctx.ws
          .update(A)
          .set({ status: targetStatus, completedAt: targetCompletedAt, updatedAt: nowIso })
          .where(eq(A.id, op.taskId));
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
        await logActivity(ctx, {
          taskId: op.taskId,
          boardId: current.boardId,
          action: "task.updated",
          batchId,
          details: { changes: { [op.field]: { from: expected, to: op.from } } },
        });
        continue;
      }

      if (op.field === "assigneeId") {
        const snap = await snapshotRow(op.taskId);
        if (!snap) continue;
        const current = await anyTaskRow(ctx, op.taskId);
        if (!current) continue;
        if (JSON.stringify(snap.assigneeId ?? null) !== JSON.stringify(op.to ?? null)) {
          skipOp("assigneeId", op.taskId);
          continue;
        }
        const from = typeof op.from === "string" ? op.from : null;
        // A person who is turned off may get the task back, one who left the workspace may not.
        if (from !== null && (await memberRole(ctx, from, { includeDisabled: true })) === null) {
          skipOp("assigneeId", op.taskId);
          continue;
        }
        await ctx.ws
          .update(A)
          .set({
            assigneeId: from,
            assignedAt: from ? nowIso : null,
            assignedBy: from ? ctx.actor : null,
            assignmentSeenAt: from ? nowIso : null,
            updatedAt: nowIso,
          })
          .where(eq(A.id, op.taskId));
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
        await logActivity(ctx, {
          taskId: op.taskId,
          boardId: current.boardId,
          action: "task.updated",
          batchId,
          details: { changes: { assigneeId: { from: current.assigneeId, to: from } }, undo: true },
        });
        continue;
      }
      const snap = await snapshotRow(op.taskId);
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
      const current = await anyTaskRow(ctx, op.taskId);
      if (!current) continue;
      if (op.field === "stageId" && typeof op.from === "string") {
        const [stage] = await ctx.ws
          .select({ id: schema.boardStages.id, boardId: schema.boardStages.boardId })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, op.from), isNull(schema.boardStages.deletedAt)))
          .limit(1);
        if (!stage || stage.boardId !== current.boardId) {
          skipOp(op.field, op.taskId);
          continue;
        }
      }
      const restoredReminder: Record<string, unknown> = {};
      if (op.field === "remindOffset") {
        if (!reminderOps.has(op.taskId) && current.status === "open") {
          const nextOffset = op.from as number | null;
          Object.assign(
            restoredReminder,
            reminderStateFor(ctx, dueFieldsOf(current).dueAt, nextOffset, ctx.now()),
          );
        }
      }
      await ctx.ws
        .update(A)
        .set({
          [op.field]: op.from,
          ...restoredReminder,
          updatedAt: nowIso,
        } as never)
        .where(eq(A.id, op.taskId));
      emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
      await logActivity(ctx, {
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
      const [present] = await ctx.ws
        .select({ taskId: schema.taskDependencies.taskId })
        .from(schema.taskDependencies)
        .where(
          and(
            eq(schema.taskDependencies.taskId, edge.taskId),
            eq(schema.taskDependencies.dependsOnId, edge.dependsOnId),
          ),
        )
        .limit(1);
      if (!present) skipOp("dependsOn", edge.taskId);
    }

    for (const { taskId, from } of ancestorSkippedBoards) {
      const [row] = await ctx.ws.select({ boardId: A.boardId }).from(A).where(eq(A.id, taskId)).limit(1);
      if (row && row.boardId !== from) skipOp("boardId", taskId);
    }

    for (const taskId of movedBackTaskIds) {
      const row = await anyTaskRow(ctx, taskId);
      if (!row || row.parentTaskId) continue;
      const stage = row.stageId
        ? (
            await ctx.ws
              .select({
                boardId: schema.boardStages.boardId,
                deletedAt: schema.boardStages.deletedAt,
              })
              .from(schema.boardStages)
              .where(eq(schema.boardStages.id, row.stageId))
              .limit(1)
          )[0]
        : null;
      if (stage && !stage.deletedAt && stage.boardId === row.boardId) continue;
      const nextStageId = (await firstStage(ctx, row.boardId))?.id ?? null;
      if (nextStageId === row.stageId) continue;
      await ctx.ws.update(A).set({ stageId: nextStageId, updatedAt: nowIso }).where(eq(A.id, taskId));
      skipOp("stageId", taskId);
      emitChange(ctx, { entity: "task", id: taskId, boardId: row.boardId, action: "updated" });
      await logActivity(ctx, {
        taskId,
        boardId: row.boardId,
        action: "task.updated",
        batchId,
        details: { changes: { stageId: { from: row.stageId, to: nextStageId } } },
      });
    }

    for (const taskId of tasks) {
      const [task] = await ctx.ws
        .select({ id: A.id, boardId: A.boardId })
        .from(A)
        .where(eq(A.id, taskId))
        .limit(1);
      if (!task) continue;
      let changed = false;
      const propertyRows = await ctx.ws
        .select({
          propertyId: schema.taskPropertyValues.propertyId,
          boardId: schema.boardProperties.boardId,
        })
        .from(schema.taskPropertyValues)
        .innerJoin(
          schema.boardProperties,
          eq(schema.boardProperties.id, schema.taskPropertyValues.propertyId),
        )
        .where(eq(schema.taskPropertyValues.taskId, taskId));
      const badProperties = propertyRows
        .filter((row) => row.boardId !== task.boardId)
        .map((row) => row.propertyId);
      if (badProperties.length) {
        await ctx.ws
          .delete(schema.taskPropertyValues)
          .where(
            and(
              eq(schema.taskPropertyValues.taskId, taskId),
              inArray(schema.taskPropertyValues.propertyId, badProperties),
            ),
          );
        skipOp("properties", taskId);
        changed = true;
      }
      const labelRows = await ctx.ws
        .select({ labelId: schema.taskLabels.labelId, boardId: schema.labels.boardId })
        .from(schema.taskLabels)
        .innerJoin(schema.labels, eq(schema.labels.id, schema.taskLabels.labelId))
        .where(eq(schema.taskLabels.taskId, taskId));
      const badLabels = labelRows.filter((row) => row.boardId !== task.boardId).map((row) => row.labelId);
      if (badLabels.length) {
        await ctx.ws
          .delete(schema.taskLabels)
          .where(and(eq(schema.taskLabels.taskId, taskId), inArray(schema.taskLabels.labelId, badLabels)));
        skipOp("labels", taskId);
        changed = true;
      }
      if (changed) {
        await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, taskId));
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
        const badResult = await ctx.ws.execute<{ taskId: string; dependsOnId: string }>(
          (workspaceId) => sql`
          select d.task_id as "taskId", d.depends_on_id as "dependsOnId"
          from task_dependencies d
          join tasks a on a.workspace_id = d.workspace_id and a.id = d.task_id
          join tasks b on b.workspace_id = d.workspace_id and b.id = d.depends_on_id
          where d.workspace_id = ${workspaceId} and a.board_id <> b.board_id
            and (d.task_id in (${placeholders}) or d.depends_on_id in (${placeholders}))
        `,
        );
        for (const edge of badResult.rows) {
          await ctx.ws
            .delete(schema.taskDependencies)
            .where(
              and(
                eq(schema.taskDependencies.taskId, edge.taskId),
                eq(schema.taskDependencies.dependsOnId, edge.dependsOnId),
              ),
            );
          skipOp("dependsOn", edge.taskId);
          await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, edge.taskId));
          const [owner] = await ctx.ws
            .select({ boardId: A.boardId })
            .from(A)
            .where(eq(A.id, edge.taskId))
            .limit(1);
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
    await ctx.ws
      .update(schema.taskBatches)
      .set({ undoneAt: nowIso })
      .where(eq(schema.taskBatches.id, batchId));
    await logActivity(ctx, {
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
