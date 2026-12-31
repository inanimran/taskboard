import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, StartOver, tx } from "../ctx";
import { nextDue, shiftDue } from "../recurrence";
import { daysBetweenDays, splitDue } from "../time";
import type { NewRow } from "../workspaceDb";
import { firstStage } from "./boards";
import { emitDependencyNeighborUpdates } from "./dependencies";
import { copyTaskFiles } from "./files";
import { lockForRemoval, lockFound, lockSubtree, lockTask } from "./locks";
import { reminderStateFor } from "./reminders";
import {
  activeUserIds,
  dueColumns,
  dueFieldsOf,
  type Task,
  type TaskPriority,
  taskDto,
  tasksDto,
} from "./shared";
import { allocateTaskNumbers } from "./taskIdentifiers";
import {
  endPosition,
  inSubtree,
  occurrenceEditedSinceSpawn,
  requireTaskRow,
  resolveTaskId,
  subtreeRepeats,
  taskDescendantIds,
} from "./taskRows";
import { deleteTasksForGood } from "./trash";
import { chunks, insertMany } from "./util";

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
export async function completeTask(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: CompleteOptions = {},
): Promise<CompleteResult> {
  return await tx(ctx, async (ctx) => {
    const cascade = opts.cascade ?? true;
    const id = await resolveTaskId(ctx, idOrIdentifier);
    // The next occurrence is a new task on the board.
    const repeats = await subtreeRepeats(ctx, [id]);
    const lock = { board: repeats ? "change" : "share" } as const;
    const locked = cascade ? await lockSubtree(ctx, id, lock) : ([await lockTask(ctx, id, lock)] as const);
    const [root] = locked;
    if (root.status === "done") return { completedIds: [], spawned: null, spawnedOccurrences: [] };
    if (!repeats && locked.some((row) => row.recurrence)) throw new StartOver();
    const atDate = opts.at !== undefined ? new Date(opts.at) : ctx.now();
    if (Number.isNaN(atDate.getTime()) || atDate.getUTCFullYear() < 1) {
      throw new ServiceError("invalid", "at: enter a valid ISO date-time");
    }
    const at = atDate.toISOString();
    const descendants = cascade ? await taskDescendantIds(ctx, root.id) : [];
    const ids = [root.id, ...descendants];
    const openIds = (
      await ctx.ws
        .select({ id: A.id })
        .from(A)
        .where(and(inArray(A.id, ids), eq(A.status, "open"), liveTask))
        .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`)
    ).map((r) => r.id);
    const ordered = [root.id, ...openIds.filter((x) => x !== root.id)];
    const taskRows = ordered.length > 0 ? await ctx.ws.select().from(A).where(inArray(A.id, ordered)) : [];
    const rowById = new Map(taskRows.map((row) => [row.id, row]));
    const present = ordered.filter((taskId) => rowById.has(taskId));
    if (present.length) {
      await ctx.ws
        .update(A)
        .set({
          status: "done",
          completedAt: at,
          updatedAt: at,
          reminderSeenAt: sql`case when ${A.remindedAt} is not null then coalesce(${A.reminderSeenAt}, ${at}) else ${A.reminderSeenAt} end`,
        })
        .where(inArray(A.id, present));
      await ctx.ws
        .update(schema.taskComments)
        .set({ answeredAt: at })
        .where(
          and(
            inArray(schema.taskComments.taskId, present),
            eq(schema.taskComments.needsAnswer, true),
            isNull(schema.taskComments.answeredAt),
            isNull(schema.taskComments.deletedAt),
          ),
        );
      const activityRows = present.map((taskId) => ({
        id: randomUUID(),
        taskId,
        boardId: rowById.get(taskId)?.boardId ?? null,
        action: "task.completed",
        actor: ctx.actor,
        userId: ctx.userId,
        details: null,
        batchId: null,
        at: ctx.now().toISOString(),
      }));
      await insertMany(ctx, schema.taskActivity, activityRows);
      for (const taskId of present) {
        emitChange(ctx, {
          entity: "task",
          id: taskId,
          boardId: rowById.get(taskId)?.boardId ?? null,
          action: "completed",
        });
      }
    }
    // Only the outermost completed recurring task spawns; its occurrence copies the subtree open.
    const isAncestor = (ancestor: string, taskId: string): boolean => {
      let current = rowById.get(taskId)?.parentTaskId ?? null;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        if (current === ancestor) return true;
        seen.add(current);
        current = rowById.get(current)?.parentTaskId ?? null;
      }
      return false;
    };
    const candidates: string[] = [];
    for (const taskId of ordered) {
      const row = rowById.get(taskId);
      if (!row?.recurrence || (await hasLiveOccurrence(ctx, row))) continue;
      let ancestorCompleted = false;
      for (const other of ordered) {
        if (other === taskId || !isAncestor(other, taskId)) continue;
        if (rowById.get(other)?.recurrence) {
          ancestorCompleted = true;
          break;
        }
      }
      if (!ancestorCompleted) candidates.push(taskId);
    }
    let spawned: Task | null = null;
    const spawnedOccurrences: Array<{ sourceId: string; task: Task }> = [];
    // Each occurrence locks its assignees; several of them lock all at once first, to keep to id order.
    if (candidates.length > 1)
      await activeUserIds(
        ctx,
        locked.flatMap((row) => row.assigneeId ?? []),
      );
    for (const taskId of candidates) {
      const occurrence = await spawnNext(ctx, taskId, new Date(at));
      if (occurrence) {
        spawnedOccurrences.push({ sourceId: taskId, task: occurrence });
        if (!spawned) spawned = occurrence;
      }
    }
    if (ordered.length) await emitDependencyNeighborUpdates(ctx, ordered);
    return { completedIds: ordered, spawned, spawnedOccurrences };
  });
}

/**
 * Reopens a task and the extra ids a completion cascaded to. With `undoCompletion` it also takes back
 * the occurrence the completion spawned, but only when that occurrence is untouched since it was
 * created; otherwise the undo is refused with a conflict instead of discarding later work. One that an
 * earlier completion spawned stays, and stays the next occurrence of the task.
 */
export async function reopenTask(
  ctx: Ctx,
  idOrIdentifier: string,
  ids?: string[],
  opts: { undoCompletion?: boolean } = {},
): Promise<Task[]> {
  return await tx(ctx, async (ctx) => {
    const { id } = await requireTaskRow(ctx, idOrIdentifier);
    const resolvedExtra: string[] = [];
    for (const raw of ids ?? []) resolvedExtra.push(await resolveTaskId(ctx, raw));
    await lockFound(ctx, async () => {
      const reopening = [id, ...resolvedExtra];
      if (!opts.undoCompletion) return reopening;
      return [...reopening, ...(await occurrenceSubtreeIds(ctx, reopening))];
    });
    await requireTaskRow(ctx, id);
    const extra = [...new Set(resolvedExtra)].filter((other) => other !== id);
    const foreign: string[] = [];
    for (const other of extra) {
      if (!(await inSubtree(ctx, id, other))) foreign.push(other);
    }
    if (foreign.length) {
      throw new ServiceError("invalid", `ids: not part of this task's cascade: ${foreign.join(", ")}`);
    }
    const wanted = [id, ...extra].filter(Boolean);
    const rows = await ctx.ws
      .select()
      .from(A)
      .where(and(inArray(A.id, wanted), eq(A.status, "done"), liveTask))
      .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`);
    const at = ctx.now().toISOString();
    if (!rows.length) return [];
    const takenBack: string[] = [];
    if (opts.undoCompletion) {
      for (const row of rows) {
        if (!row.nextTaskId || !(await hasLiveOccurrence(ctx, row))) continue;
        if (!(await spawnedByLastCompletion(ctx, row.id, row.nextTaskId))) continue;
        if (!(await removeOccurrence(ctx, row.nextTaskId))) {
          throw new ServiceError(
            "conflict",
            "undo: the next occurrence has been edited since it was created. Reopen it instead.",
          );
        }
        takenBack.push(row.id);
      }
    }
    if (takenBack.length) {
      await ctx.ws.update(A).set({ nextTaskId: null, updatedAt: at }).where(inArray(A.id, takenBack));
    }
    if (opts.undoCompletion) {
      const clearReminderSeen = rows
        .filter((row) => row.completedAt && row.remindedAt && row.reminderSeenAt === row.completedAt)
        .map((row) => row.id);
      if (clearReminderSeen.length) {
        await ctx.ws.update(A).set({ reminderSeenAt: null }).where(inArray(A.id, clearReminderSeen));
      }
      await reopenQuestionsAnsweredByCompletion(ctx, rows);
    }
    await ctx.ws
      .update(A)
      .set({ status: "open", completedAt: null, updatedAt: at })
      .where(
        inArray(
          A.id,
          rows.map((row) => row.id),
        ),
      );
    const reopened = rows.map((row) => row.id);
    const activityRows = rows.map((row) => ({
      id: randomUUID(),
      taskId: row.id,
      boardId: row.boardId,
      action: "task.reopened",
      actor: ctx.actor,
      userId: ctx.userId,
      details: null,
      batchId: null,
      at: ctx.now().toISOString(),
    }));
    await insertMany(ctx, schema.taskActivity, activityRows);
    for (const row of rows) {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reopened" });
    }
    await emitDependencyNeighborUpdates(ctx, reopened);
    const result = await ctx.ws
      .select()
      .from(A)
      .where(and(inArray(A.id, reopened), liveTask))
      .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`);
    return await tasksDto(ctx, result);
  });
}

/**
 * Whether the last completion of a task made this occurrence. A task that was reopened and completed
 * again keeps the one it had, which then has nothing to do with undoing the later completion.
 */
export async function spawnedByLastCompletion(
  ctx: Ctx,
  taskId: string,
  occurrenceId: string,
): Promise<boolean> {
  const H = schema.taskActivity;
  const [spawn] = await ctx.ws
    .select({ seq: H.seq, details: H.details })
    .from(H)
    .where(and(eq(H.taskId, occurrenceId), eq(H.action, "task.spawned")))
    .limit(1);
  if (spawn?.details?.from !== taskId) return false;
  // A completion writes its own line first and then that of the occurrence.
  const [later] = await ctx.ws
    .select({ id: H.id })
    .from(H)
    .where(and(eq(H.taskId, taskId), eq(H.action, "task.completed"), gt(H.seq, spawn.seq)))
    .limit(1);
  return later === undefined;
}

/**
 * Takes back a next occurrence with everything below it, as if it had never been made: not in the
 * trash, and with no history. Returns false, and changes nothing, when somebody touched it since. The
 * caller has locked it with its subtree.
 */
export async function removeOccurrence(ctx: Ctx, id: string): Promise<boolean> {
  const subtree = async () => [id, ...(await taskDescendantIds(ctx, id))];
  await lockForRemoval(ctx, await subtree());
  if (await occurrenceEditedSinceSpawn(ctx, id)) return false;
  const ids = await subtree();
  const rows = await ctx.ws.select({ id: A.id, boardId: A.boardId }).from(A).where(inArray(A.id, ids));
  await deleteTasksForGood(ctx, ids);
  for (const row of rows) {
    emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "deleted" });
  }
  return true;
}

/** Reopens the questions these completions auto-answered, matching each task's completion time. */
export async function reopenQuestionsAnsweredByCompletion(
  ctx: Ctx,
  tasks: Array<{ id: string; completedAt: string | null }>,
): Promise<void> {
  const answeredPairs: Array<{ taskId: string; at: string }> = [];
  for (const task of tasks) {
    if (task.completedAt) answeredPairs.push({ taskId: task.id, at: task.completedAt });
  }
  for (const chunk of chunks(answeredPairs)) {
    if (!chunk.length) continue;
    const values = sql.join(
      chunk.map((pair) => sql`(${pair.taskId}::text, ${pair.at}::timestamptz)`),
      sql`, `,
    );
    await ctx.ws.execute(
      (workspaceId) => sql`
      update task_comments as c
      set answered_at = null
      from (values ${values}) as v(task_id, completed_at)
      where c.workspace_id = ${workspaceId}
        and c.task_id = v.task_id
        and c.needs_answer
        and c.answered_at = v.completed_at
        and c.deleted_at is null
    `,
    );
  }
}

// ---------------------------------------------------------------------------
// recurrence spawning
// ---------------------------------------------------------------------------

async function hasLiveOccurrence(ctx: Ctx, row: typeof A.$inferSelect): Promise<boolean> {
  if (!row.nextTaskId) return false;
  const [found] = await ctx.ws
    .select({ id: A.id })
    .from(A)
    .where(and(eq(A.id, row.nextTaskId), liveTask))
    .limit(1);
  return Boolean(found);
}

/** The next occurrences of `ids` with everything below them. */
async function occurrenceSubtreeIds(ctx: Ctx, ids: string[]): Promise<string[]> {
  const rows = await ctx.ws.select({ nextTaskId: A.nextTaskId }).from(A).where(inArray(A.id, ids));
  const next = rows.map((row) => row.nextTaskId).filter((id): id is string => id !== null);
  return [...next, ...(await taskDescendantIds(ctx, next))];
}

type SubtreeNode = {
  id: string;
  title: string | null;
  notes: string | null;
  boardId: string;
  priority: TaskPriority;
  dueDate: string | null;
  dueAt: string | null;
  remindOffset: number | null;
  recurrence: string | null;
  recurrenceDay: number | null;
  recurrenceClock: string | null;
  parentTaskId: string | null;
  position: number;
  assigneeId: string | null;
  assignedBy: string | null;
  createdBy: string | null;
  createdByUserId: string | null;
  nextTaskId: string | null;
  depth: number;
};

/**
 * Creates the next occurrence of a just-completed recurring task inside the caller's transaction.
 * It does nothing unless the task has a recurrence and has no live occurrence. The whole subtree is
 * copied under it as open; due dates move by the same number of days as the task's own.
 */
async function spawnNext(ctx: Ctx, taskId: string, nowDate: Date): Promise<Task | null> {
  const [row] = await ctx.ws.select().from(A).where(eq(A.id, taskId)).limit(1);
  if (!row?.recurrence) return null;
  if (await hasLiveOccurrence(ctx, row)) return null;
  const tz = ctx.workspace.timezone;
  const rowDue = dueFieldsOf(row);
  const newDue = nextDue(
    row.recurrence,
    rowDue.dueAt ?? "",
    row.recurrenceDay ?? 0,
    nowDate,
    tz,
    row.recurrenceClock,
  );
  if (!newDue) return null;
  let stageId: string | null = null;
  let position: number;
  if (row.parentTaskId) {
    position = await endPosition(ctx, eq(A.parentTaskId, row.parentTaskId));
  } else {
    const first = await firstStage(ctx, row.boardId);
    if (!first) return null;
    stageId = first.id;
    position = await endPosition(ctx, and(eq(A.boardId, row.boardId), eq(A.stageId, stageId)));
  }

  const result = await ctx.ws.execute<Omit<SubtreeNode, "dueAt"> & { dueAt: string | Date | null }>(
    (workspaceId) => sql`
    with recursive d(id, depth) as (
      select id, 1 from tasks where workspace_id = ${workspaceId} and parent_task_id = ${taskId} and deleted_at is null
      union
      select t.id, d.depth + 1 from tasks t join d on t.parent_task_id = d.id
      where t.workspace_id = ${workspaceId} and t.deleted_at is null
    )
    select t.id, t.title, t.notes, t.board_id as "boardId", t.priority,
      t.due_date as "dueDate", t.due_at as "dueAt", t.remind_offset as "remindOffset",
      t.recurrence, t.recurrence_day as "recurrenceDay", t.recurrence_clock as "recurrenceClock",
      t.parent_task_id as "parentTaskId", t.position, t.assignee_id as "assigneeId",
      t.assigned_by as "assignedBy", t.created_by as "createdBy",
      t.created_by_user_id as "createdByUserId", t.next_task_id as "nextTaskId", d.depth
    from tasks t join d on d.id = t.id
    where t.workspace_id = ${workspaceId}
    order by d.depth, t.position, t.id collate "C"
  `,
  );
  const nodes: SubtreeNode[] = result.rows.map((node) => ({
    ...node,
    dueAt: node.dueAt == null ? null : new Date(node.dueAt).toISOString(),
  }));
  const spawnedUnder = new Set(nodes.flatMap((node) => (node.nextTaskId ? [node.nextTaskId] : [])));
  const copiedOld = new Set<string>([taskId]);
  const copiedNodes: SubtreeNode[] = [];
  for (const node of nodes) {
    if (!node.parentTaskId || !copiedOld.has(node.parentTaskId) || spawnedUnder.has(node.id)) continue;
    copiedOld.add(node.id);
    copiedNodes.push(node);
  }

  const sourceIds = [taskId, ...copiedNodes.map((node) => node.id)];
  const enabledAssignees = await activeUserIds(ctx, [
    ...[row.assigneeId, ...copiedNodes.map((node) => node.assigneeId)].filter((id): id is string =>
      Boolean(id),
    ),
  ]);
  const labelsByTask = new Map<string, string[]>();
  const propertiesByTask = new Map<string, Array<{ propertyId: string; value: unknown }>>();
  const mentionsByTask = new Map<string, Array<{ targetTaskId: string; text: string }>>();
  for (const chunk of chunks(sourceIds)) {
    const labelRows = await ctx.ws
      .select({ taskId: schema.taskLabels.taskId, labelId: schema.taskLabels.labelId })
      .from(schema.taskLabels)
      .where(inArray(schema.taskLabels.taskId, chunk));
    for (const label of labelRows) {
      const list = labelsByTask.get(label.taskId);
      if (list) list.push(label.labelId);
      else labelsByTask.set(label.taskId, [label.labelId]);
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
      const list = propertiesByTask.get(property.taskId);
      const item = { propertyId: property.propertyId, value: property.value };
      if (list) list.push(item);
      else propertiesByTask.set(property.taskId, [item]);
    }
    const mentionRows = await ctx.ws
      .select({
        sourceTaskId: schema.taskMentions.sourceTaskId,
        targetTaskId: schema.taskMentions.targetTaskId,
        text: schema.taskMentions.text,
      })
      .from(schema.taskMentions)
      .where(
        and(inArray(schema.taskMentions.sourceTaskId, chunk), isNull(schema.taskMentions.sourceCommentId)),
      )
      .orderBy(
        sql`${schema.taskMentions.sourceTaskId} collate "C" asc`,
        asc(schema.taskMentions.createdAt),
        asc(schema.taskMentions.seq),
      );
    for (const mention of mentionRows) {
      const list = mentionsByTask.get(mention.sourceTaskId);
      const item = { targetTaskId: mention.targetTaskId, text: mention.text };
      if (list) list.push(item);
      else mentionsByTask.set(mention.sourceTaskId, [item]);
    }
  }
  for (const labels of labelsByTask.values()) labels.sort();

  const boardIds = [...new Set([row.boardId, ...copiedNodes.map((node) => node.boardId)])];
  const numbersByBoard = new Map<string, number[]>();
  for (const boardId of boardIds) {
    const count = 1 + copiedNodes.filter((node) => node.boardId === boardId).length;
    numbersByBoard.set(boardId, await allocateTaskNumbers(ctx, boardId, count));
  }
  const nextNumberByBoard = new Map<string, number>();

  const oldDay = splitDue(rowDue.dueAt ?? "", tz);
  const newDay = splitDue(newDue, tz);
  const delta = oldDay && newDay ? daysBetweenDays(oldDay.day, newDay.day) : 0;
  const now = ctx.now();
  const nowIso = now.toISOString();
  const rootReminder = reminderStateFor(ctx, newDue, row.remindOffset, now);
  const rootNewId = randomUUID();
  const taskRows: NewRow<typeof A>[] = [];
  const labelRows: NewRow<typeof schema.taskLabels>[] = [];
  const propertyRows: NewRow<typeof schema.taskPropertyValues>[] = [];
  const mentionRows: NewRow<typeof schema.taskMentions>[] = [];
  const activityRows: NewRow<typeof schema.taskActivity>[] = [];
  const changes: { id: string; boardId: string }[] = [];
  const newOf = new Map<string, string>([[taskId, rootNewId]]);

  const takeNumber = (boardId: string): number => {
    const numbers = numbersByBoard.get(boardId) ?? [];
    const index = nextNumberByBoard.get(boardId) ?? 0;
    nextNumberByBoard.set(boardId, index + 1);
    const number = numbers[index];
    if (number === undefined) throw new ServiceError("not_found", "Board not found");
    return number;
  };
  const pushMentions = (
    sourceTaskId: string,
    newId: string,
    actor: string | null,
    userId: string | null,
    createdAt: string,
  ) => {
    for (const mention of (mentionsByTask.get(sourceTaskId) ?? []).slice(0, 50)) {
      mentionRows.push({
        id: randomUUID(),
        sourceTaskId: newId,
        sourceCommentId: null,
        targetTaskId: mention.targetTaskId,
        text: mention.text,
        actor,
        userId,
        createdAt,
      });
    }
  };

  const rootAssignee = row.assigneeId && enabledAssignees.has(row.assigneeId) ? row.assigneeId : null;
  taskRows.push({
    id: rootNewId,
    number: takeNumber(row.boardId),
    title: row.title,
    notes: row.notes,
    boardId: row.boardId,
    stageId,
    status: "open",
    priority: row.priority,
    ...dueColumns(newDue, rowDue.dueHasTime),
    remindOffset: row.remindOffset,
    remindedAt: rootReminder.remindedAt,
    reminderSeenAt: rootReminder.reminderSeenAt,
    recurrence: row.recurrence,
    recurrenceDay: row.recurrenceDay,
    recurrenceClock: row.recurrenceClock,
    parentTaskId: row.parentTaskId,
    position,
    completedAt: null,
    assigneeId: rootAssignee,
    assignedAt: rootAssignee ? nowIso : null,
    assignedBy: rootAssignee ? (row.assignedBy ?? ctx.actor) : null,
    assignmentSeenAt: rootAssignee ? nowIso : null,
    createdBy: row.createdBy,
    createdByUserId: row.createdByUserId,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  for (const labelId of labelsByTask.get(taskId) ?? []) {
    labelRows.push({ taskId: rootNewId, labelId });
  }
  for (const property of propertiesByTask.get(taskId) ?? []) {
    propertyRows.push({
      taskId: rootNewId,
      propertyId: property.propertyId,
      value: property.value,
    });
  }
  pushMentions(taskId, rootNewId, row.createdBy, row.createdByUserId, nowIso);

  for (const node of copiedNodes) {
    const id = randomUUID();
    const parentTaskId = newOf.get(node.parentTaskId ?? "");
    if (!parentTaskId) continue;
    const nodeDue = dueFieldsOf(node);
    const due = nodeDue.dueAt ? shiftDue(nodeDue.dueAt, delta, tz) || null : null;
    const remindOffset = due ? node.remindOffset : null;
    const reminder = reminderStateFor(ctx, due, remindOffset, now);
    const nodeAssignee = node.assigneeId && enabledAssignees.has(node.assigneeId) ? node.assigneeId : null;
    taskRows.push({
      id,
      number: takeNumber(node.boardId),
      title: node.title,
      notes: node.notes,
      boardId: node.boardId,
      stageId: null,
      status: "open",
      priority: node.priority,
      ...dueColumns(due, nodeDue.dueHasTime),
      remindOffset,
      remindedAt: reminder.remindedAt,
      reminderSeenAt: reminder.reminderSeenAt,
      recurrence: node.recurrence,
      recurrenceDay: node.recurrenceDay,
      recurrenceClock: node.recurrenceClock,
      parentTaskId,
      position: node.position,
      completedAt: null,
      assigneeId: nodeAssignee,
      assignedAt: nodeAssignee ? nowIso : null,
      assignedBy: nodeAssignee ? (node.assignedBy ?? ctx.actor) : null,
      assignmentSeenAt: nodeAssignee ? nowIso : null,
      createdBy: node.createdBy,
      createdByUserId: node.createdByUserId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    for (const labelId of labelsByTask.get(node.id) ?? []) {
      labelRows.push({ taskId: id, labelId });
    }
    for (const property of propertiesByTask.get(node.id) ?? []) {
      propertyRows.push({ taskId: id, propertyId: property.propertyId, value: property.value });
    }
    pushMentions(node.id, id, node.createdBy, node.createdByUserId, nowIso);
    newOf.set(node.id, id);
    changes.push({ id, boardId: node.boardId });
    activityRows.push({
      id: randomUUID(),
      taskId: id,
      boardId: node.boardId,
      action: "task.created",
      actor: ctx.actor,
      userId: ctx.userId,
      details: { from: node.id, dueAt: due },
      batchId: null,
      at: ctx.now().toISOString(),
    });
  }
  activityRows.push({
    id: randomUUID(),
    taskId: rootNewId,
    boardId: row.boardId,
    action: "task.spawned",
    actor: ctx.actor,
    userId: ctx.userId,
    // How many subtasks came with it tells later whether one has left; see occurrenceEditedSinceSpawn.
    details: { from: taskId, dueAt: newDue, copies: changes.length },
    batchId: null,
    at: ctx.now().toISOString(),
  });

  await insertMany(ctx, A, taskRows);
  await insertMany(ctx, schema.taskLabels, labelRows);
  await insertMany(ctx, schema.taskPropertyValues, propertyRows);
  await insertMany(ctx, schema.taskMentions, mentionRows);
  await copyTaskFiles(ctx, newOf);
  await insertMany(ctx, schema.taskActivity, activityRows);
  for (const change of changes) {
    emitChange(ctx, { entity: "task", id: change.id, boardId: change.boardId, action: "created" });
  }
  await ctx.ws.update(A).set({ nextTaskId: rootNewId, updatedAt: nowIso }).where(eq(A.id, taskId));
  emitChange(ctx, { entity: "task", id: rootNewId, boardId: row.boardId, action: "created" });
  const [spawned] = await ctx.ws.select().from(A).where(eq(A.id, rootNewId)).limit(1);
  if (!spawned) return null;
  return await taskDto(ctx, spawned);
}
