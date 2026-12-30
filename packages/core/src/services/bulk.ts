import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { type Ctx, emitChange, StartOver, snapshot, tx } from "../ctx";
import type { NewRow } from "../workspaceDb";
import { logActivities, logActivity, type PendingActivity } from "./activity";
import { requireActiveBoard, resolveBoardId } from "./boards";
import { completeTask, reopenTask } from "./completion";
import { dependencyIds, dependencyOwnerIdsTouching } from "./dependencies";
import { setTaskLabels, taskLabelIds } from "./labels";
import { lockFound } from "./locks";
import { taskPropertyValuesRaw } from "./properties";
import {
  activeUserIds,
  type BatchOp,
  dueFieldsOf,
  type TaskPriority,
  type TaskRow,
  validatePriority,
} from "./shared";
import { getStage } from "./stages";
import { type TaskChange, updateTaskRows } from "./taskEdits";
import { getTaskRow, requireTaskRow, resolveTaskId, subtreeRepeats, taskDescendantIds } from "./taskRows";
import { boardMoveReach, deleteTask, type TaskPatch, updateTaskInTx, validateAssignee } from "./tasks";
import { batchIdOf } from "./trash";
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
    // Only an edit of the tasks' own fields can wait; what moves them reads them again.
    const collectUpdates = collectTaskActivity && patch.stageId === undefined;
    const pendingUpdates = new Map<string, TaskChange>();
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
          ...(collectUpdates ? { collectUpdates: pendingUpdates } : {}),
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
    await updateTaskRows(ctx, pendingUpdates);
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
