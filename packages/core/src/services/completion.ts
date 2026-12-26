import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { nextDue, shiftDue } from "../recurrence";
import { daysBetweenDays, splitDue } from "../time";
import { logActivity } from "./activity";
import { firstStage } from "./boards";
import { emitDependencyNeighborUpdates } from "./dependencies";
import { taskLabelIds } from "./labels";
import { copyTaskMentions } from "./mentions";
import { copyTaskPropertyValues } from "./properties";
import { type Task, type TaskPriority, taskDto, tasksDto } from "./shared";
import { allocateTaskNumber } from "./taskIdentifiers";
import {
  endPosition,
  inSubtree,
  occurrenceEditedSinceSpawn,
  requireTaskRow,
  resolveTaskId,
  taskDescendantIds,
} from "./taskRows";
import { softDelete } from "./trash";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

export type CompleteResult = {
  /** The task and every descendant completed by this call. */
  completedIds: string[];
  /** The next occurrence a recurring task spawned, when it did. */
  spawned: Task | null;
  /** Every occurrence spawned by this completion, with the task that spawned it. */
  spawnedOccurrences: Array<{ sourceId: string; task: Task }>;
};

export type CompleteOptions = { cascade?: boolean; at?: string };

/**
 * Completes a task. With `cascade` (the default) every open descendant completes too. A recurring task spawns its next occurrence in the first stage of its board (or as its
 * parent's sibling when it is a subtask) and never twice: `nextTaskId` plus the occurrence's existence
 * prevent duplicates.
 */
export function completeTask(ctx: Ctx, idOrIdentifier: string, opts: CompleteOptions = {}): CompleteResult {
  return tx(ctx, () => {
    const root = requireTaskRow(ctx, idOrIdentifier);
    if (root.status === "done") return { completedIds: [], spawned: null, spawnedOccurrences: [] };
    const cascade = opts.cascade ?? true;
    const atDate = opts.at !== undefined ? new Date(opts.at) : ctx.now();
    if (Number.isNaN(atDate.getTime())) {
      throw new ServiceError("invalid", "at: enter a valid ISO date-time");
    }
    const at = atDate.toISOString();
    const descendants = cascade ? taskDescendantIds(ctx, root.id) : [];
    const ids = [root.id, ...descendants];
    const openIds = ctx.db
      .select({ id: A.id })
      .from(A)
      .where(and(inArray(A.id, ids), eq(A.status, "open"), liveTask))
      .all()
      .map((r) => r.id);
    const ordered = [root.id, ...openIds.filter((x) => x !== root.id)];
    for (const taskId of ordered) {
      ctx.db
        .update(A)
        .set({
          status: "done",
          completedAt: at,
          updatedAt: at,
          reminderSeenAt: sql`case when ${A.remindedAt} is not null then coalesce(${A.reminderSeenAt}, ${at}) else ${A.reminderSeenAt} end`,
        })
        .where(eq(A.id, taskId))
        .run();
      const row = ctx.db.select().from(A).where(eq(A.id, taskId)).get();
      if (!row) continue;
      ctx.db
        .update(schema.taskComments)
        .set({ answeredAt: at })
        .where(
          and(
            eq(schema.taskComments.taskId, taskId),
            eq(schema.taskComments.needsAnswer, true),
            isNull(schema.taskComments.answeredAt),
            isNull(schema.taskComments.deletedAt),
          ),
        )
        .run();
      emitChange(ctx, { entity: "task", id: taskId, boardId: row.boardId, action: "completed" });
      logActivity(ctx, { taskId, boardId: row.boardId, action: "task.completed" });
    }
    // Only the outermost completed recurring task spawns; its occurrence copies the subtree open.
    const candidates = ordered.filter((taskId) => {
      const row = ctx.db.select().from(A).where(eq(A.id, taskId)).get();
      if (!row?.recurrence || hasLiveOccurrence(ctx, row)) return false;
      const ancestorCompleted = ordered.some((other) => {
        if (other === taskId || !inSubtree(ctx, other, taskId)) return false;
        return Boolean(
          ctx.db.select({ recurrence: A.recurrence }).from(A).where(eq(A.id, other)).get()?.recurrence,
        );
      });
      return !ancestorCompleted;
    });
    let spawned: Task | null = null;
    const spawnedOccurrences: Array<{ sourceId: string; task: Task }> = [];
    for (const taskId of candidates) {
      const occurrence = spawnNext(ctx, taskId, new Date(at));
      if (occurrence) {
        spawnedOccurrences.push({ sourceId: taskId, task: occurrence });
        if (!spawned) spawned = occurrence;
      }
    }
    if (ordered.length) emitDependencyNeighborUpdates(ctx, ordered);
    return { completedIds: ordered, spawned, spawnedOccurrences };
  });
}

/**
 * Reopens a task and the extra ids a completion cascaded to. With `undoCompletion` it also trashes
 * the occurrence the completion spawned, but only when that occurrence is untouched since it was
 * created; otherwise the undo is refused with a conflict instead of discarding later work.
 */
export function reopenTask(
  ctx: Ctx,
  idOrIdentifier: string,
  ids?: string[],
  opts: { undoCompletion?: boolean } = {},
): Task[] {
  return tx(ctx, () => {
    const root = requireTaskRow(ctx, idOrIdentifier);
    const id = root.id;
    const extra = [...new Set((ids ?? []).map((raw) => resolveTaskId(ctx, raw)))].filter(
      (other) => other !== id,
    );
    const foreign = extra.filter((other) => !inSubtree(ctx, id, other));
    if (foreign.length) {
      throw new ServiceError("invalid", `ids: not part of this task's cascade: ${foreign.join(", ")}`);
    }
    const wanted = [id, ...extra].filter(Boolean);
    const rows = ctx.db
      .select()
      .from(A)
      .where(and(inArray(A.id, wanted), eq(A.status, "done"), liveTask))
      .all();
    const at = ctx.now().toISOString();
    if (opts.undoCompletion) {
      for (const row of rows) {
        if (!hasLiveOccurrence(ctx, row)) continue;
        const nextId = row.nextTaskId;
        if (!nextId) continue;
        const occurrence = ctx.db
          .select()
          .from(A)
          .where(and(eq(A.id, nextId), liveTask))
          .get();
        if (occurrence && occurrenceEditedSinceSpawn(ctx, occurrence.id)) {
          throw new ServiceError(
            "conflict",
            "undo: the next occurrence has been edited since it was created. Reopen it instead.",
          );
        }
        if (occurrence) {
          softDelete(ctx, "task", occurrence.id);
          logActivity(ctx, {
            taskId: occurrence.id,
            boardId: occurrence.boardId,
            action: "task.deleted",
            details: { byUndo: true },
          });
        }
        ctx.db.update(A).set({ nextTaskId: null, updatedAt: at }).where(eq(A.id, row.id)).run();
      }
    }
    for (const row of rows) {
      ctx.db
        .update(A)
        .set({
          status: "open",
          completedAt: null,
          ...(opts.undoCompletion &&
          row.completedAt &&
          row.remindedAt &&
          row.reminderSeenAt === row.completedAt
            ? { reminderSeenAt: null }
            : {}),
          updatedAt: at,
        })
        .where(eq(A.id, row.id))
        .run();
      if (opts.undoCompletion && row.completedAt) {
        ctx.db
          .update(schema.taskComments)
          .set({ answeredAt: null })
          .where(
            and(
              eq(schema.taskComments.taskId, row.id),
              sql`${schema.taskComments.needsAnswer} = 1`,
              eq(schema.taskComments.answeredAt, row.completedAt),
              isNull(schema.taskComments.deletedAt),
            ),
          )
          .run();
      }
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reopened" });
      logActivity(ctx, { taskId: row.id, boardId: row.boardId, action: "task.reopened" });
    }
    const reopened = rows.map((row) => row.id);
    if (!reopened.length) return [];
    emitDependencyNeighborUpdates(ctx, reopened);
    const result = ctx.db
      .select()
      .from(A)
      .where(and(inArray(A.id, reopened), liveTask))
      .all();
    return tasksDto(ctx, result);
  });
}

// ---------------------------------------------------------------------------
// recurrence spawning
// ---------------------------------------------------------------------------

function hasLiveOccurrence(ctx: Ctx, row: typeof A.$inferSelect): boolean {
  if (!row.nextTaskId) return false;
  return Boolean(
    ctx.db
      .select({ id: A.id })
      .from(A)
      .where(and(eq(A.id, row.nextTaskId), liveTask))
      .get(),
  );
}

type SubtreeNode = {
  id: string;
  title: string | null;
  notes: string | null;
  boardId: string;
  priority: TaskPriority;
  dueAt: string | null;
  dueHasTime: boolean | number;
  remindOffset: number | null;
  recurrence: string | null;
  recurrenceDay: number | null;
  recurrenceClock: string | null;
  parentTaskId: string | null;
  position: number;
  createdBy: string | null;
  nextTaskId: string | null;
  depth: number;
};

/**
 * Creates the next occurrence of a just-completed recurring task inside the caller's transaction.
 * It does nothing unless the task has a recurrence and has no live occurrence. The whole subtree is
 * copied under it as open; due dates move by the same number of days as the task's own.
 */
function spawnNext(ctx: Ctx, taskId: string, nowDate: Date): Task | null {
  const row = ctx.db.select().from(A).where(eq(A.id, taskId)).get();
  if (!row?.recurrence) return null;
  if (hasLiveOccurrence(ctx, row)) return null;
  const tz = ctx.tz;
  const newDue = nextDue(
    row.recurrence,
    row.dueAt ?? "",
    row.recurrenceDay ?? 0,
    nowDate,
    tz,
    row.recurrenceClock,
  );
  if (!newDue) return null;
  let stageId: string | null = null;
  let position: number;
  if (row.parentTaskId) {
    position = endPosition(ctx, eq(A.parentTaskId, row.parentTaskId));
  } else {
    const first = firstStage(ctx, row.boardId);
    if (!first) return null;
    stageId = first.id;
    position = endPosition(ctx, and(eq(A.boardId, row.boardId), eq(A.stageId, stageId)));
  }
  const id = randomUUID();
  const nowIso = ctx.now().toISOString();
  ctx.db
    .insert(A)
    .values({
      id,
      number: allocateTaskNumber(ctx, row.boardId),
      title: row.title,
      notes: row.notes,
      boardId: row.boardId,
      stageId,
      status: "open",
      priority: row.priority,
      dueAt: newDue,
      dueHasTime: row.dueHasTime,
      remindOffset: row.remindOffset,
      recurrence: row.recurrence,
      recurrenceDay: row.recurrenceDay,
      recurrenceClock: row.recurrenceClock,
      parentTaskId: row.parentTaskId,
      position,
      completedAt: null,
      createdBy: row.createdBy,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();
  for (const labelId of taskLabelIds(ctx, taskId)) {
    ctx.db.insert(schema.taskLabels).values({ taskId: id, labelId }).run();
  }
  copyTaskPropertyValues(ctx, taskId, id);
  copyTaskMentions(ctx, taskId, id, row.createdBy, nowIso);
  const oldDay = splitDue(row.dueAt ?? "", tz);
  const newDay = splitDue(newDue, tz);
  const delta = oldDay && newDay ? daysBetweenDays(oldDay.day, newDay.day) : 0;
  copySubtree(ctx, taskId, id, delta, tz);
  ctx.db.update(A).set({ nextTaskId: id, updatedAt: nowIso }).where(eq(A.id, taskId)).run();
  const spawned = ctx.db.select().from(A).where(eq(A.id, id)).get();
  if (!spawned) return null;
  emitChange(ctx, { entity: "task", id, boardId: spawned.boardId, action: "created" });
  logActivity(ctx, {
    taskId: id,
    boardId: spawned.boardId,
    action: "task.spawned",
    details: { from: taskId, dueAt: newDue },
  });
  return taskDto(ctx, spawned);
}

/** Copies every live descendant of `oldRoot` under `newRoot`, parents before children. */
function copySubtree(ctx: Ctx, oldRoot: string, newRoot: string, delta: number, tz: string): number {
  const nodes = ctx.db.all<SubtreeNode>(sql`
    with recursive d(id, depth) as (
      select id, 1 from tasks where parent_task_id = ${oldRoot} and deleted_at is null
      union
      select t.id, d.depth + 1 from tasks t join d on t.parent_task_id = d.id
      where t.deleted_at is null
    )
    select t.id, t.title, t.notes, t.board_id as boardId, t.priority,
      t.due_at as dueAt, t.due_has_time as dueHasTime, t.remind_offset as remindOffset,
      t.recurrence, t.recurrence_day as recurrenceDay, t.recurrence_clock as recurrenceClock,
      t.parent_task_id as parentTaskId, t.position, t.created_by as createdBy,
      t.next_task_id as nextTaskId, d.depth
    from tasks t join d on d.id = t.id
    order by d.depth, t.position, t.id
  `);
  const spawnedUnder = new Set(nodes.flatMap((n) => (n.nextTaskId ? [n.nextTaskId] : [])));
  const newOf = new Map<string, string>([[oldRoot, newRoot]]);
  const nowIso = ctx.now().toISOString();
  let copied = 0;
  for (const node of nodes) {
    const parentId = node.parentTaskId ? newOf.get(node.parentTaskId) : undefined;
    if (!parentId || spawnedUnder.has(node.id)) continue;
    const id = randomUUID();
    const due = node.dueAt ? shiftDue(node.dueAt, delta, tz) || null : null;
    ctx.db
      .insert(A)
      .values({
        id,
        number: allocateTaskNumber(ctx, node.boardId),
        title: node.title,
        notes: node.notes,
        boardId: node.boardId,
        stageId: null,
        status: "open",
        priority: node.priority,
        dueAt: due,
        dueHasTime: Boolean(node.dueHasTime),
        remindOffset: due ? node.remindOffset : null,
        recurrence: node.recurrence,
        recurrenceDay: node.recurrenceDay,
        recurrenceClock: node.recurrenceClock,
        parentTaskId: parentId,
        position: node.position,
        createdBy: node.createdBy,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    for (const labelId of taskLabelIds(ctx, node.id)) {
      ctx.db.insert(schema.taskLabels).values({ taskId: id, labelId }).run();
    }
    copyTaskPropertyValues(ctx, node.id, id);
    copyTaskMentions(ctx, node.id, id, node.createdBy, nowIso);
    newOf.set(node.id, id);
    copied++;
    emitChange(ctx, { entity: "task", id, boardId: node.boardId, action: "created" });
    logActivity(ctx, {
      taskId: id,
      boardId: node.boardId,
      action: "task.created",
      details: { from: node.id, dueAt: due },
    });
  }
  return copied;
}
