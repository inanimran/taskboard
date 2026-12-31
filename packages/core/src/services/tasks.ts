import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, StartOver, snapshot, tx } from "../ctx";
import { parseTaskIdentifier, taskIdentifierOf } from "../identifiers";
import { normalizeTaskDue, parseRecurrence, recurrenceDayFor, validateRemindOffset } from "../recurrence";
import { clockOf, dueDay, instantForClockOnCallerDay, isDateOnly, isDateString } from "../time";
import type { NewRow } from "../workspaceDb";
import { logActivity, logNotesSaveActivity, type PendingActivity } from "./activity";
import {
  ensureDefaultBoard,
  firstStage,
  getDefaultBoardId,
  requireActiveBoard,
  resolveBoardId,
} from "./boards";
import {
  type DependencyChange,
  type DependencyInput,
  dependencyOwnerIdsTouching,
  emitDependencyNeighborUpdates,
  planDependencyChange,
  removeCrossBoardDependencies,
  writeDependencyChange,
} from "./dependencies";
import { copyTaskFiles, syncFileRefs } from "./files";
import { taskLabelIds, validateLabelIds } from "./labels";
import { lockFound, lockSubtree, lockTask, lockTasks } from "./locks";
import { memberRole } from "./memberRole";
import { syncMentions } from "./mentions";
import { applyTaskProperties, migrateTaskPropertyValues, type PropertyChangeMap } from "./properties";
import { reminderStateAfterEdit, reminderStateFor } from "./reminders";
import {
  activeUsers,
  assignmentColumnsFor,
  diff,
  dueColumns,
  dueFieldsOf,
  loadReadContext,
  MAX_DUPLICATE_SUBTREE,
  normalizeNotes,
  type Task,
  type TaskPriority,
  type TaskRow,
  taskDto,
  tasksDto,
  toTask,
  validatePriority,
  validateRecurrence,
  validateTitle,
} from "./shared";
import { getStage } from "./stages";
import type { TaskChange } from "./taskEdits";
import { allocateTaskNumber, allocateTaskNumbers, boardKeysFor } from "./taskIdentifiers";
import {
  endPosition,
  findTaskRowByIdentifier,
  getTaskRow,
  inSubtree,
  positionAfterRow,
  relativePosition,
  requireTaskRow,
  resolveTaskId,
  siblingRows,
  taskDescendantIds,
  updateTaskPositions,
} from "./taskRows";
import { batchIdOf, restoreBatch, softDelete } from "./trash";
import { chunks, insertMany } from "./util";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

async function rowById(ctx: Ctx, id: string): Promise<typeof A.$inferSelect> {
  const [row] = await ctx.ws.select().from(A).where(eq(A.id, id)).limit(1);
  if (!row) throw new ServiceError("not_found", "Task not found");
  return row;
}

/** Field changes between two rows, with due columns reported in their API shape. */
function diffTaskRows(before: typeof A.$inferSelect, after: typeof A.$inferSelect): Record<string, unknown> {
  const raw = diff(before, after);
  const changes: Record<string, unknown> = {};
  let dueAdded = false;
  for (const [key, change] of Object.entries(raw)) {
    if (key === "assignedAt" || key === "assignedBy" || key === "assignmentSeenAt") continue;
    if (key === "dueDate" || key === "dueAt") {
      if (dueAdded) continue;
      dueAdded = true;
      const from = dueFieldsOf(before);
      const to = dueFieldsOf(after);
      if (from.dueAt !== to.dueAt) changes.dueAt = { from: from.dueAt, to: to.dueAt };
      if (from.dueHasTime !== to.dueHasTime) {
        changes.dueHasTime = { from: from.dueHasTime, to: to.dueHasTime };
      }
      continue;
    }
    changes[key] = change;
  }
  return changes;
}

/** A task that is not in the trash, or a resolved id lookup. */
export async function getTask(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: { includeTrashed?: boolean } = {},
): Promise<Task | null> {
  return await snapshot(ctx, async (ctx) => {
    const id = await resolveTaskId(ctx, idOrIdentifier, opts);
    const [row] = await ctx.ws
      .select()
      .from(A)
      .where(and(eq(A.id, id), ...(opts.includeTrashed ? [] : [liveTask])))
      .limit(1);
    return row ? await taskDto(ctx, row) : null;
  });
}

/** Resolves a typed identifier (`WEB-12`, `web12`, `web 12`) to a live task, trashed optionally. */
export async function findTaskByIdentifier(
  ctx: Ctx,
  raw: string,
  opts: { includeTrashed?: boolean } = {},
): Promise<Task | null> {
  if (parseTaskIdentifier(raw) === null) return null;
  return await snapshot(ctx, async (ctx) => {
    const row = await findTaskRowByIdentifier(ctx, raw, opts);
    return row ? await taskDto(ctx, row) : null;
  });
}

/** Where a new task goes, with its board, parent and dependencies locked. */
async function lockForNewTask(
  ctx: Ctx,
  input: NewTask,
): Promise<{ parent: TaskRow | null; boardId: string; stageId: string | null }> {
  // Unknown references are left for the dependency check to refuse.
  const dependsOn: string[] = [];
  for (const ref of input.dependsOn ?? []) dependsOn.push(await resolveTaskId(ctx, ref));
  if (input.parentTaskId) {
    const { id } = await requireTaskRow(ctx, input.parentTaskId);
    await lockTasks(ctx, [id, ...dependsOn], { board: "change" });
    const parent = await requireTaskRow(ctx, id);
    await requireActiveBoard(ctx, parent.boardId);
    return { parent, boardId: parent.boardId, stageId: null };
  }
  const boardId = input.boardId
    ? ((await resolveBoardId(ctx, input.boardId)) ?? input.boardId)
    : ((await getDefaultBoardId(ctx)) ?? (await ensureDefaultBoard(ctx)).id);
  await lockTasks(ctx, dependsOn, { board: "change", boards: [boardId] });
  await requireActiveBoard(ctx, boardId);
  if (input.stageId) {
    const stage = await getStage(ctx, input.stageId);
    if (!stage || stage.boardId !== boardId) {
      throw new ServiceError("invalid", "stageId: that stage is not on this board");
    }
    return { parent: null, boardId, stageId: stage.id };
  }
  const first = await firstStage(ctx, boardId);
  if (!first) throw new ServiceError("conflict", "This board has no stages; add one first");
  return { parent: null, boardId, stageId: first.id };
}

/**
 * Checks that an assignee exists and is enabled, locking their account row after the task's locks
 * so a concurrent disable or removal waits (or this waits for it) and the task never lands on an
 * account that just lost its access. Re-sending the current assignee is a no-op, even when that account is disabled. Only an
 * undo passes `onDisabledRestored`, which lets it put a disabled account back.
 */
export async function validateAssignee(
  ctx: Ctx,
  assigneeId: string | null | undefined,
  currentAssigneeId?: string | null,
  opts: { lock?: boolean; onDisabledRestored?: () => void } = {},
): Promise<string | null> {
  if (assigneeId === null || assigneeId === undefined) return null;
  if (currentAssigneeId !== undefined && assigneeId === currentAssigneeId) return assigneeId;
  const query = ctx.ws
    .select({ id: schema.users.id, username: schema.users.username, disabledAt: schema.users.disabledAt })
    .from(schema.workspaceMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
    .where(eq(schema.workspaceMembers.userId, assigneeId))
    .limit(1);
  const [user] = opts.lock === false ? await query : await query.for("share", { of: schema.users });
  // Whoever was removed while this waited for the lock is still in that answer, but not in a new one.
  const left = opts.lock !== false && (await memberRole(ctx, assigneeId, { includeDisabled: true })) === null;
  if (!user || left) throw new ServiceError("invalid", "assigneeId: user not found");
  if (user.disabledAt !== null) {
    if (!opts.onDisabledRestored) {
      throw new ServiceError("invalid", `assigneeId: "${user.username}" is disabled`);
    }
    opts.onDisabledRestored();
  }
  return user.id;
}

type AssigneeChange = { from: string | null; to: string | null; undo: boolean | null };

/**
 * A task's assignee changes that still stand, oldest first. An entry marked as an undo takes away the
 * change it took back, along with any made after that one.
 */
async function standingAssigneeChanges(ctx: Ctx, taskId: string): Promise<AssigneeChange[]> {
  const { rows } = await ctx.ws.execute<AssigneeChange>(
    (workspaceId) => sql`
    select a.details->'changes'->'assigneeId'->>'from' as "from",
      a.details->'changes'->'assigneeId'->>'to' as "to",
      (a.details->>'undo')::boolean as "undo"
    from task_activity a
    where a.workspace_id = ${workspaceId} and a.task_id = ${taskId}
      and json_typeof(a.details->'changes'->'assigneeId') = 'object'
    order by a.seq
  `,
  );
  const standing: AssigneeChange[] = [];
  for (const row of rows) {
    const undone = row.undo
      ? standing.findLastIndex((change) => change.from === row.to && change.to === row.from)
      : -1;
    if (undone >= 0) standing.length = undone;
    else standing.push(row);
  }
  return standing;
}

export type NewTask = {
  title?: string | null;
  notes?: string | null;
  boardId?: string | null;
  stageId?: string | null;
  status?: "open" | "done";
  priority?: TaskPriority | "none";
  dueAt?: string | null;
  remindOffset?: number | null;
  recurrence?: string | null;
  parentTaskId?: string | null;
  position?: number;
  assigneeId?: string | null;
  /** Labels to attach atomically; each must belong to the task's board. */
  labelIds?: string[];
  /** Property values keyed by property id or exact property name. */
  properties?: Record<string, unknown>;
  /** Tasks this task waits for, as ids or identifiers; the full list. */
  dependsOn?: string[];
};

export async function createTask(ctx: Ctx, input: NewTask): Promise<Task> {
  return await tx(ctx, async (ctx) => {
    const { parent, boardId, stageId } = await lockForNewTask(ctx, input);
    const assigneeId = await validateAssignee(ctx, input.assigneeId);
    const labelIds = input.labelIds?.length ? await validateLabelIds(ctx, boardId, input.labelIds) : [];
    const due = normalizeTaskDue(input.dueAt, ctx.tz);
    const title = validateTitle(input.title);
    const remindOffset = validateRemindOffset(input.remindOffset);
    if (remindOffset !== null && !due.dueAt) {
      throw new ServiceError("invalid", "Set a due date to get a reminder");
    }
    const recurrence = validateRecurrence(input.recurrence, due.dueAt);
    const recurrenceDay = due.dueAt
      ? recurrenceDayFor(recurrence ?? "", "", due.dueAt, "", null, ctx.workspace.timezone)
      : null;
    const recurrenceClock = recurrence && due.dueHasTime ? clockOf(due.dueAt, ctx.workspace.timezone) : null;
    const status = input.status === "done" ? "done" : "open";
    const now = ctx.now();
    const nowIso = now.toISOString();
    const reminder = reminderStateFor(ctx, due.dueAt, due.dueAt ? remindOffset : null, now);
    const id = randomUUID();
    const position =
      input.position ??
      (await endPosition(
        ctx,
        parent
          ? eq(A.parentTaskId, parent.id)
          : and(eq(A.boardId, boardId), stageId ? eq(A.stageId, stageId) : isNull(A.stageId)),
      ));
    const number = await allocateTaskNumber(ctx, boardId);
    const notes = normalizeNotes(input.notes);
    const assignment = assignmentColumnsFor(ctx, assigneeId, nowIso);
    await ctx.ws.insert(A).values({
      id,
      number,
      title,
      notes,
      boardId,
      stageId,
      status,
      priority: validatePriority(input.priority),
      ...dueColumns(due.dueAt, due.dueHasTime),
      remindOffset: due.dueAt ? remindOffset : null,
      remindedAt: reminder.remindedAt,
      reminderSeenAt: reminder.reminderSeenAt,
      recurrence,
      recurrenceDay,
      recurrenceClock,
      parentTaskId: parent?.id ?? null,
      position,
      completedAt: status === "done" ? nowIso : null,
      assigneeId,
      ...assignment,
      createdBy: ctx.actor,
      createdByUserId: ctx.userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await syncMentions(ctx, id, null, notes);
    await syncFileRefs(ctx, id, null, notes);
    for (const labelId of [...labelIds].sort()) {
      await ctx.ws.insert(schema.taskLabels).values({ taskId: id, labelId });
    }
    const applied = await applyTaskProperties(ctx, boardId, id, input.properties);
    const rowBeforeDeps = await rowById(ctx, id);
    if (input.dependsOn?.length) {
      const change = await planDependencyChange(ctx, rowBeforeDeps, { dependsOn: input.dependsOn });
      await writeDependencyChange(ctx, rowBeforeDeps, change, { emit: false });
    }
    const row = await rowById(ctx, id);
    emitChange(ctx, { entity: "task", id, boardId, action: "created" });
    if (labelIds.length) {
      await logActivity(ctx, {
        taskId: id,
        boardId,
        action: "task.labels_set",
        details: { from: [], to: [...labelIds].sort() },
      });
    }
    if (applied.changed) {
      await logActivity(ctx, {
        taskId: id,
        boardId,
        action: "task.properties_set",
        details: {
          properties: Object.fromEntries(
            Object.entries(applied.changes).map(([name, change]) => [name, change.to]),
          ),
        },
      });
    }
    await logActivity(ctx, {
      taskId: id,
      boardId,
      action: "task.created",
      details: { title: row.title, ...(row.assigneeId ? { assigneeId: row.assigneeId } : {}) },
    });
    return await taskDto(ctx, row);
  });
}

export type TaskPatchExpected = {
  title?: string | null;
  notes?: string | null;
  priority?: TaskPriority | "none";
  dueAt?: string | null;
  remindOffset?: number | null;
  recurrence?: string | null;
  boardId?: string;
  stageId?: string | null;
  assigneeId?: string | null;
  labelIds?: string[];
};

export type TaskPatch = {
  assigneeId?: string | null;
  title?: string | null;
  notes?: string | null;
  priority?: TaskPriority | "none";
  dueAt?: string | null;
  remindOffset?: number | null;
  recurrence?: string | null;
  parentTaskId?: string | null;
  boardId?: string | null;
  stageId?: string | null;
  position?: number;
  /** Property values keyed by property id or exact property name; null/empty removes a value. */
  properties?: Record<string, unknown>;
  /** Full replacement list of tasks this task waits for, as ids or identifiers. */
  dependsOn?: string[];
  /** Tasks to add to the dependency list without touching the others. */
  addDependsOn?: string[];
  /** Tasks to remove from the dependency list. */
  removeDependsOn?: string[];
  /** Full replacement list of labels, of the board the task is on afterwards. */
  labelIds?: string[];
  /** Labels to add without touching the others. */
  addLabelIds?: string[];
  /** Labels to remove without touching the others. */
  removeLabelIds?: string[];
  /**
   * Values the change started from. When one was changed since, and not to what this patch wants, all of it
   * fails with `stale_write` before any change.
   */
  expected?: TaskPatchExpected;
  /**
   * Says that `assigneeId` takes back an assignee change; `undo.assigneeId` is whom that change set. Refused
   * when the task has somebody else by now. The person put back may be disabled only if they had the task
   * right before the change being taken back.
   */
  undo?: { assigneeId: string | null };
};

/**
 * Updates a task's own fields. Moving stage/board/parent goes through the same positioning logic as
 * `moveTask`; completion stays in `completeTask`/`reopenTask` so descendants and recurrence stay right.
 */
export async function updateTask(ctx: Ctx, idOrIdentifier: string, patch: TaskPatch): Promise<Task> {
  return await tx(ctx, async (ctx) => await taskDto(ctx, await updateTaskInTx(ctx, idOrIdentifier, patch)));
}

/** The fields besides the texts that are not what the patch started from, nor what it wants. */
async function changedSince(ctx: Ctx, before: TaskRow, patch: TaskPatch): Promise<string[]> {
  const { expected = {} } = patch;
  const dueOf = (value: string | null) => normalizeTaskDue(value, ctx.tz).dueAt;
  // A board can be named by its key too. One that is not there matches none, and says nothing more.
  const boardOf = async (ref: string | null | undefined) => ref && ((await resolveBoardId(ctx, ref)) ?? ref);
  const due = dueFieldsOf(before).dueAt;
  // A repeating task keeps its time when it only gets another day.
  const keepsClock = before.recurrenceClock !== null && patch.recurrence === undefined;
  const isWantedDay = keepsClock && due && patch.dueAt && dueDay(due, ctx.tz) === patch.dueAt.trim();
  const pairs: [string, unknown, unknown, unknown][] = [
    ["priority", before.priority, expected.priority, patch.priority],
    [
      "dueAt",
      due,
      expected.dueAt === undefined ? undefined : dueOf(expected.dueAt),
      isWantedDay ? due : patch.dueAt === undefined ? undefined : dueOf(patch.dueAt),
    ],
    ["remindOffset", before.remindOffset, expected.remindOffset, patch.remindOffset],
    [
      "recurrence",
      before.recurrence,
      expected.recurrence === undefined ? undefined : parseRecurrence(expected.recurrence) || null,
      patch.recurrence === undefined ? undefined : parseRecurrence(patch.recurrence) || null,
    ],
    ["boardId", before.boardId, await boardOf(expected.boardId), await boardOf(patch.boardId)],
    ["stageId", before.stageId, expected.stageId, patch.stageId],
    ["assigneeId", before.assigneeId, expected.assigneeId, patch.assigneeId],
  ];
  if (expected.labelIds) {
    const rows = await ctx.ws
      .select({ id: schema.taskLabels.labelId })
      .from(schema.taskLabels)
      .where(eq(schema.taskLabels.taskId, before.id));
    const sorted = (ids: string[] | undefined) => ids && [...new Set(ids)].sort().join();
    const stored = sorted(rows.map(({ id }) => id));
    let next: string | undefined;
    if (patch.labelIds !== undefined) {
      next = sorted(patch.labelIds);
    } else if (patch.addLabelIds !== undefined || patch.removeLabelIds !== undefined) {
      const wanted = new Set(expected.labelIds);
      for (const id of patch.addLabelIds ?? []) wanted.add(id);
      for (const id of patch.removeLabelIds ?? []) wanted.delete(id);
      next = sorted([...wanted]);
    }
    pairs.push(["labelIds", stored, sorted(expected.labelIds), next]);
  }
  return pairs.flatMap(([field, stored, started, next]) =>
    started !== undefined && stored !== started && stored !== next ? [field] : [],
  );
}

const MAX_LABELS_PER_TASK = 200;

type LabelChange = { before: string[]; after: string[]; changed: boolean };

/**
 * Plans a locked task's labels after a replacement, additions and removals. As with dependencies, a
 * replacement ignores additions sent beside it, and removals apply last, so removing wins.
 */
async function planLabelChange(
  ctx: Ctx,
  task: { id: string; boardId: string },
  patch: Pick<TaskPatch, "labelIds" | "addLabelIds" | "removeLabelIds">,
): Promise<LabelChange> {
  const before = await taskLabelIds(ctx, task.id);
  let afterSet = new Set(before);
  if (patch.labelIds !== undefined) {
    afterSet = new Set(await validateLabelIds(ctx, task.boardId, patch.labelIds));
  } else if (patch.addLabelIds !== undefined) {
    for (const id of await validateLabelIds(ctx, task.boardId, patch.addLabelIds)) afterSet.add(id);
  }
  if (patch.removeLabelIds !== undefined) {
    for (const id of patch.removeLabelIds) afterSet.delete(id);
  }
  if (afterSet.size > MAX_LABELS_PER_TASK) {
    throw new ServiceError("invalid", `labels: a task can have at most ${MAX_LABELS_PER_TASK} labels`);
  }
  const after = [...afterSet].sort();
  return {
    before,
    after,
    changed: before.length !== after.length || before.some((id, index) => id !== after[index]),
  };
}

/** Applies a planned label change to a locked task, with history and one event when it changed. */
async function applyLabelChange(
  ctx: Ctx,
  task: { id: string; boardId: string },
  patch: Pick<TaskPatch, "labelIds" | "addLabelIds" | "removeLabelIds">,
): Promise<boolean> {
  const change = await planLabelChange(ctx, task, patch);
  if (!change.changed) return false;
  await ctx.ws.delete(schema.taskLabels).where(eq(schema.taskLabels.taskId, task.id));
  await insertMany(
    ctx,
    schema.taskLabels,
    change.after.map((labelId) => ({ taskId: task.id, labelId })),
  );
  const nowIso = ctx.now().toISOString();
  await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, task.id));
  emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
  await logActivity(ctx, {
    taskId: task.id,
    boardId: task.boardId,
    action: "task.labels_set",
    details: { from: change.before, to: change.after },
  });
  return true;
}

type TaskPlacement = { parentTaskId?: string | null; boardId?: string | null };

/**
 * Locks a live task and whatever else the change reaches, and returns the task as it is now. An
 * edit or a move inside the board locks only the task. A new parent or new dependencies lock those
 * tasks too, and a move to another board brings the subtree and the tasks that wait for it.
 */
async function lockForChange(
  ctx: Ctx,
  idOrIdentifier: string,
  change: TaskPlacement & DependencyInput,
): Promise<TaskRow> {
  const seen = await requireTaskRow(ctx, idOrIdentifier);
  const { id } = seen;
  // Unknown references are left for the change itself to refuse.
  const parentId = change.parentTaskId ? await resolveTaskId(ctx, change.parentTaskId) : null;
  const parent = parentId ? await getTaskRow(ctx, parentId) : null;
  const boardId =
    parent?.boardId ??
    (change.boardId ? ((await resolveBoardId(ctx, change.boardId)) ?? change.boardId) : seen.boardId);
  const dependsOn: string[] = [];
  for (const ref of [...(change.dependsOn ?? []), ...(change.addDependsOn ?? [])]) {
    dependsOn.push(await resolveTaskId(ctx, ref));
  }
  const changesBoard = boardId !== seen.boardId;
  const changesStructure =
    changesBoard ||
    (change.parentTaskId !== undefined && parentId !== seen.parentTaskId) ||
    change.dependsOn !== undefined ||
    change.addDependsOn !== undefined ||
    change.removeDependsOn !== undefined;
  const reach = [id, ...(parentId ? [parentId] : []), ...dependsOn];
  const rows = changesBoard
    ? await lockFound(ctx, async () => [...reach, ...(await boardMoveReach(ctx, [id]))], {
        board: "change",
        boards: [boardId],
      })
    : await lockTasks(ctx, reach, { board: changesStructure ? "change" : "share" });
  const row = rows.get(id);
  if (!row || row.deletedAt) throw new ServiceError("not_found", "Task not found");
  // The task or its new parent may have moved while this waited, and the change now needs more.
  const targetNow = (parent && rows.get(parent.id)?.boardId) ?? (change.boardId ? boardId : row.boardId);
  const needsBoardMove = targetNow !== row.boardId;
  const needsParent = change.parentTaskId !== undefined && parentId !== row.parentTaskId;
  if (needsBoardMove ? !changesBoard : needsParent && !changesStructure) throw new StartOver();
  return row;
}

/** What a move of these tasks to another board changes: their subtrees and the tasks waiting for them. */
export async function boardMoveReach(ctx: Ctx, ids: string[]): Promise<string[]> {
  const moving = [...ids, ...(await taskDescendantIds(ctx, ids))];
  return [...moving, ...(await dependencyOwnerIdsTouching(ctx, moving))];
}

/** Fields whose change reads the task again, so that everything else has to be written by then. */
const READS_AGAIN = [
  "boardId",
  "stageId",
  "parentTaskId",
  "position",
  "labelIds",
  "addLabelIds",
  "removeLabelIds",
  "dependsOn",
  "addDependsOn",
  "removeDependsOn",
  "properties",
  "notes",
] as const satisfies readonly (keyof TaskPatch)[];

/**
 * The update itself, returning the stored row; callers inside a transaction avoid building the DTO.
 * A caller that passes `before` has locked the task and what the patch reaches. One that passes
 * `collectUpdates` writes them itself, which works for a patch with none of `READS_AGAIN`.
 */
export async function updateTaskInTx(
  ctx: Ctx,
  idOrIdentifier: string,
  patch: TaskPatch,
  opts: {
    before?: TaskRow;
    collectActivity?: PendingActivity[];
    collectUpdates?: Map<string, TaskChange>;
    assigneeChecked?: boolean;
  } = {},
): Promise<typeof A.$inferSelect> {
  if (opts.collectUpdates) {
    const field = READS_AGAIN.find((name) => patch[name] !== undefined);
    if (field) throw new Error(`An update with ${field} cannot be collected: it reads the task again`);
  }
  const before = opts.before ?? (await lockForChange(ctx, idOrIdentifier, patch));
  const id = before.id;
  const nowIso = ctx.now().toISOString();
  const beforeDue = dueFieldsOf(before);
  let dueAfter: string | null = beforeDue.dueAt;
  const values: Partial<NewRow<typeof A>> = {};
  if (patch.undo && patch.assigneeId === undefined) {
    throw new ServiceError("invalid", "undo: pass assigneeId with the previous assignee");
  }
  let undoesAssignee = false;
  if (patch.assigneeId !== undefined) {
    let restoredDisabled = false;
    if (patch.undo && patch.assigneeId !== before.assigneeId) {
      if (before.assigneeId !== patch.undo.assigneeId) {
        throw new ServiceError("conflict", "The assignee was changed again since");
      }
      const last = (await standingAssigneeChanges(ctx, id)).at(-1);
      undoesAssignee = last?.from === patch.assigneeId && last.to === before.assigneeId;
    }
    const nextAssigneeId = opts.assigneeChecked
      ? (patch.assigneeId ?? null)
      : await validateAssignee(ctx, patch.assigneeId, before.assigneeId, {
          ...(undoesAssignee
            ? {
                onDisabledRestored: () => {
                  restoredDisabled = true;
                },
              }
            : {}),
        });
    if (nextAssigneeId !== before.assigneeId) {
      values.assigneeId = nextAssigneeId;
      Object.assign(values, assignmentColumnsFor(ctx, nextAssigneeId, nowIso));
      if (restoredDisabled) values.assignmentSeenAt = nowIso;
    }
  }
  if (patch.title !== undefined) values.title = validateTitle(patch.title);
  if (patch.notes !== undefined) values.notes = normalizeNotes(patch.notes);

  if (patch.expected) {
    const stale = await changedSince(ctx, before, patch);
    const changedFields = stale.length > 0;
    if (patch.expected.title !== undefined) {
      const stored = before.title ?? "";
      const started = patch.expected.title ?? "";
      const next = patch.title !== undefined ? (values.title ?? "") : undefined;
      if (stored !== started && stored !== next) stale.push("title");
    }
    if (patch.expected.notes !== undefined) {
      const stored = before.notes ?? "";
      const started = patch.expected.notes ?? "";
      const next = patch.notes !== undefined ? (values.notes ?? "") : undefined;
      if (stored !== started && stored !== next) stale.push("notes");
    }
    if (stale.length) {
      const what = changedFields
        ? "The task was changed since"
        : "Task text changed since you started editing";
      throw new ServiceError("stale_write", what, { task: await taskDto(ctx, before) });
    }
  }

  if (patch.priority !== undefined) values.priority = validatePriority(patch.priority);

  if (patch.dueAt !== undefined) {
    let due = normalizeTaskDue(patch.dueAt, ctx.tz);
    let preservedClock: string | null = null;
    const rawDue = typeof patch.dueAt === "string" ? patch.dueAt.trim() : null;
    const keepsRecurrence =
      patch.recurrence === undefined
        ? before.recurrence !== null
        : patch.recurrence !== null && patch.recurrence.trim() !== "";
    const hasTimedClock =
      beforeDue.dueHasTime && beforeDue.dueAt !== null && before.recurrenceClock !== null && keepsRecurrence;
    if (hasTimedClock) {
      if (rawDue !== null && isDateOnly(rawDue)) {
        if (!isDateString(rawDue)) throw new ServiceError("invalid", "Enter a valid due date");
        const next = instantForClockOnCallerDay(
          rawDue,
          before.recurrenceClock as string,
          ctx.tz,
          ctx.workspace.timezone,
          beforeDue.dueAt as string,
        );
        if (next) {
          due = { dueAt: next, dueHasTime: true };
          preservedClock = before.recurrenceClock;
        }
      } else if (due.dueHasTime && due.dueAt && beforeDue.dueAt) {
        const oldLocalClock = clockOf(beforeDue.dueAt, ctx.tz);
        const nextLocalClock = clockOf(due.dueAt, ctx.tz);
        if (oldLocalClock && nextLocalClock && oldLocalClock === nextLocalClock) {
          const chosenDay = dueDay(due.dueAt, ctx.tz);
          if (chosenDay) {
            const next = instantForClockOnCallerDay(
              chosenDay,
              before.recurrenceClock as string,
              ctx.tz,
              ctx.workspace.timezone,
              beforeDue.dueAt,
            );
            if (next) {
              due = { dueAt: next, dueHasTime: true };
              preservedClock = before.recurrenceClock;
            }
          }
        }
      }
    }
    Object.assign(values, dueColumns(due.dueAt, due.dueHasTime));
    dueAfter = due.dueAt;
    if (patch.recurrence !== undefined) {
      values.recurrence = validateRecurrence(patch.recurrence, due.dueAt);
      values.recurrenceDay = due.dueAt
        ? recurrenceDayFor(
            values.recurrence ?? "",
            before.recurrence ?? "",
            due.dueAt,
            beforeDue.dueAt ?? "",
            before.recurrenceDay,
            ctx.workspace.timezone,
          )
        : null;
    } else if (before.recurrence) {
      values.recurrenceDay = due.dueAt
        ? recurrenceDayFor(
            before.recurrence,
            before.recurrence,
            due.dueAt,
            beforeDue.dueAt ?? "",
            before.recurrenceDay,
            ctx.workspace.timezone,
          )
        : null;
    }
    const rule = values.recurrence !== undefined ? values.recurrence : before.recurrence;
    if (rule && due.dueHasTime) {
      values.recurrenceClock =
        preservedClock ??
        (due.dueAt === beforeDue.dueAt && before.recurrence !== null
          ? before.recurrenceClock
          : clockOf(due.dueAt, ctx.workspace.timezone));
    } else {
      values.recurrenceClock = null;
    }
    if (!due.dueAt) {
      values.remindOffset = null;
      if (patch.recurrence === undefined && before.recurrence) {
        values.recurrence = null;
        values.recurrenceDay = null;
      }
    }
  }

  if (patch.remindOffset !== undefined) {
    if (patch.remindOffset !== null && !dueAfter) {
      throw new ServiceError("invalid", "Set a due date to get a reminder");
    }
    values.remindOffset = validateRemindOffset(patch.remindOffset);
  }

  if (patch.recurrence !== undefined && patch.dueAt === undefined) {
    values.recurrence = validateRecurrence(patch.recurrence, beforeDue.dueAt);
    values.recurrenceDay = beforeDue.dueAt
      ? recurrenceDayFor(
          values.recurrence ?? "",
          before.recurrence ?? "",
          beforeDue.dueAt,
          beforeDue.dueAt,
          before.recurrenceDay,
          ctx.workspace.timezone,
        )
      : null;
    const kept =
      before.recurrence !== null ? before.recurrenceClock : clockOf(beforeDue.dueAt, ctx.workspace.timezone);
    values.recurrenceClock = values.recurrence && beforeDue.dueHasTime ? kept : null;
  }

  if (patch.dueAt !== undefined || patch.remindOffset !== undefined) {
    const nextDue = dueAfter;
    const nextOffset = values.remindOffset !== undefined ? values.remindOffset : before.remindOffset;
    const reminder = reminderStateAfterEdit(
      ctx,
      {
        dueAt: beforeDue.dueAt,
        remindOffset: before.remindOffset,
        remindedAt: before.remindedAt,
        reminderSeenAt: before.reminderSeenAt,
      },
      nextDue,
      nextOffset,
      ctx.now(),
    );
    if (reminder) {
      values.remindedAt = reminder.remindedAt;
      values.reminderSeenAt = reminder.reminderSeenAt;
    }
  }

  if (Object.keys(values).length) {
    values.updatedAt = nowIso;
    if (opts.collectUpdates) opts.collectUpdates.set(id, values);
    else await ctx.ws.update(A).set(values).where(eq(A.id, id));
  }

  let normalizedParent = patch.parentTaskId;
  if (normalizedParent !== undefined && normalizedParent !== null) {
    normalizedParent = (await requireTaskRow(ctx, normalizedParent)).id;
  }
  const normalizedBoardId =
    patch.boardId === undefined || patch.boardId === null
      ? patch.boardId
      : ((await resolveBoardId(ctx, patch.boardId)) ?? patch.boardId);
  const moved =
    (normalizedParent !== undefined && normalizedParent !== before.parentTaskId) ||
    (normalizedBoardId !== undefined && normalizedBoardId !== before.boardId) ||
    (patch.stageId !== undefined && patch.stageId !== before.stageId) ||
    patch.position !== undefined;
  let after: typeof A.$inferSelect;
  let moveInfo: MoveOutcome | null = null;
  if (moved) {
    moveInfo = await moveTaskInTx(
      ctx,
      id,
      {
        parentTaskId: normalizedParent,
        boardId: normalizedBoardId,
        stageId: patch.stageId,
        position: patch.position,
      },
      { announceRoot: false, before },
    );
    after = moveInfo.row;
  } else {
    after = (Object.keys(values).length ? { ...before, ...values } : before) as typeof A.$inferSelect;
  }
  let propertyChanges: PropertyChangeMap = moveInfo?.propertyChanges ?? {};
  if (patch.properties !== undefined) {
    const applied = await applyTaskProperties(ctx, after.boardId, id, patch.properties);
    propertyChanges = { ...propertyChanges, ...applied.changes };
    if (applied.changed) {
      const nowIso = ctx.now().toISOString();
      await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, id));
      after = await rowById(ctx, id);
    }
  }
  if (
    patch.dependsOn !== undefined ||
    patch.addDependsOn !== undefined ||
    patch.removeDependsOn !== undefined
  ) {
    const current = await rowById(ctx, id);
    const change = await planDependencyChange(ctx, current, {
      dependsOn: patch.dependsOn,
      addDependsOn: patch.addDependsOn,
      removeDependsOn: patch.removeDependsOn,
    });
    await writeDependencyChange(ctx, current, change);
    after = await rowById(ctx, id);
  }
  if (before.notes !== after.notes) {
    await syncMentions(ctx, id, null, after.notes);
    await syncFileRefs(ctx, id, null, after.notes);
  }
  const changes: Record<string, unknown> = diffTaskRows(before, after);
  if (Object.keys(propertyChanges).length) changes.properties = propertyChanges;
  if (Object.keys(changes).length) {
    const fromBoardId = moveInfo?.fromBoardId;
    emitChange(ctx, {
      entity: "task",
      id,
      boardId: after.boardId,
      ...(fromBoardId ? { fromBoardId } : {}),
      action: moved ? "moved" : "updated",
    });
    const keys = Object.keys(changes);
    const notes = keys.length === 1 && keys[0] === "notes" ? changes.notes : null;
    if (!moved && notes && typeof notes === "object") {
      const change = notes as { from?: unknown; to?: unknown };
      await logNotesSaveActivity(
        ctx,
        id,
        after.boardId,
        typeof change.from === "string" ? change.from : null,
        typeof change.to === "string" ? change.to : null,
      );
    } else {
      const entry = {
        taskId: id,
        boardId: after.boardId,
        action: moved ? "task.moved" : "task.updated",
        details: {
          changes,
          ...(undoesAssignee ? { undo: true } : {}),
          ...(moveInfo?.droppedLabelIds.length ? { droppedLabelIds: moveInfo.droppedLabelIds } : {}),
        },
      };
      if (opts.collectActivity) opts.collectActivity.push({ ...entry, id: randomUUID() });
      else await logActivity(ctx, entry);
    }
  }
  if (before.title !== after.title || before.status !== after.status || before.stageId !== after.stageId) {
    await emitDependencyNeighborUpdates(ctx, [id]);
  }
  if (patch.labelIds !== undefined || patch.addLabelIds !== undefined || patch.removeLabelIds !== undefined) {
    if (await applyLabelChange(ctx, { id, boardId: after.boardId }, patch)) {
      after = await rowById(ctx, id);
    }
  }
  return after;
}

export type TaskMove = {
  parentTaskId?: string | null;
  boardId?: string | null;
  stageId?: string | null;
  position?: number;
  beforeId?: string | null;
  afterId?: string | null;
};

export async function moveTask(ctx: Ctx, idOrIdentifier: string, move: TaskMove): Promise<Task> {
  return await tx(
    ctx,
    async (ctx) => await taskDto(ctx, (await moveTaskInTx(ctx, idOrIdentifier, move)).row),
  );
}

type MoveOutcome = {
  row: typeof A.$inferSelect;
  fromBoardId: string | null;
  droppedLabelIds: string[];
  propertyChanges: PropertyChangeMap;
  dependencyChanges: DependencyChange[];
};

export type BoardMoveRow = {
  taskId: string;
  fromBoardId: string;
  fromNumber: number;
  toBoardId: string;
  toNumber: number;
};

/** Moves every task in the subtree to `nextBoardId`, renumbering and recording old identifiers. */
async function reassignBoardSubtree(
  ctx: Ctx,
  rootId: string,
  nextBoardId: string,
  nowIso: string,
): Promise<{ ids: string[]; moved: BoardMoveRow[] }> {
  const ids = [rootId, ...(await taskDescendantIds(ctx, rootId))];
  const uniqueIds = [...new Set(ids)];
  const rows = await ctx.ws
    .select({ id: A.id, boardId: A.boardId, number: A.number })
    .from(A)
    .where(inArray(A.id, uniqueIds));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const orderedIds = uniqueIds.filter((taskId) => byId.has(taskId));
  const fresh = await allocateTaskNumbers(ctx, nextBoardId, orderedIds.length);
  const assignments: Array<{ taskId: string; row: (typeof rows)[number]; nextNumber: number }> = [];
  for (const taskId of orderedIds) {
    const row = byId.get(taskId);
    const assigned = fresh.shift();
    if (row && assigned !== undefined) assignments.push({ taskId, row, nextNumber: assigned });
  }
  const oldIdentifierRows = assignments.map(({ taskId, row }) => ({
    boardId: row.boardId,
    number: row.number,
    taskId,
    movedAt: nowIso,
  }));
  for (const chunk of chunks(oldIdentifierRows, 5000)) {
    await ctx.ws.insert(schema.taskOldIdentifiers).values(chunk).onConflictDoNothing();
  }
  for (const chunk of chunks(assignments)) {
    if (!chunk.length) continue;
    const values = sql.join(
      chunk.map((item) => sql`(${item.taskId}::text, ${item.nextNumber}::integer)`),
      sql`, `,
    );
    await ctx.ws.execute(
      (workspaceId) => sql`
      update tasks as t
      set board_id = ${nextBoardId}, number = v.number, updated_at = ${nowIso}::timestamptz
      from (values ${values}) as v(id, number)
      where t.workspace_id = ${workspaceId} and t.id = v.id
    `,
    );
  }
  const moved: BoardMoveRow[] = assignments.map(({ taskId, row, nextNumber: assigned }) => ({
    taskId,
    fromBoardId: row.boardId,
    fromNumber: row.number,
    toBoardId: nextBoardId,
    toNumber: assigned,
  }));
  return { ids: uniqueIds, moved };
}

async function moveTaskInTx(
  ctx: Ctx,
  idOrIdentifier: string,
  move: TaskMove,
  opts: { announceRoot?: boolean; before?: TaskRow } = {},
): Promise<MoveOutcome> {
  const before = opts.before ?? (await lockForChange(ctx, idOrIdentifier, move));
  const id = before.id;
  const nowIso = ctx.now().toISOString();
  const values: Partial<NewRow<typeof A>> = { updatedAt: nowIso };
  const moveBoardId =
    move.boardId === undefined || move.boardId === null
      ? move.boardId
      : ((await resolveBoardId(ctx, move.boardId)) ?? move.boardId);
  let nextParent = before.parentTaskId;
  let nextBoard = before.boardId;
  let nextStage = before.stageId;

  if (move.parentTaskId !== undefined) {
    if (move.parentTaskId === null) {
      nextParent = null;
      const boardId = moveBoardId ?? before.boardId;
      await requireActiveBoard(ctx, boardId);
      const stageId = move.stageId ?? before.stageId ?? null;
      let resolvedStageId: string;
      if (stageId !== null) {
        const stageRow = await getStage(ctx, stageId);
        if (!stageRow || stageRow.boardId !== boardId) {
          throw new ServiceError("invalid", "stageId: that stage is not on this board");
        }
        resolvedStageId = stageId;
      } else {
        const first = await firstStage(ctx, boardId);
        if (!first) throw new ServiceError("conflict", "This board has no stages; add one first");
        if (first.boardId !== boardId) {
          throw new ServiceError("invalid", "stageId: that stage is not on this board");
        }
        resolvedStageId = first.id;
      }
      nextBoard = boardId;
      nextStage = resolvedStageId;
    } else {
      const parent = await requireTaskRow(ctx, move.parentTaskId);
      if (parent.id === id || (await inSubtree(ctx, id, parent.id))) {
        throw new ServiceError("invalid", "A task cannot move under itself or one of its subtasks");
      }
      await requireActiveBoard(ctx, parent.boardId);
      nextParent = parent.id;
      nextBoard = parent.boardId;
      nextStage = null;
    }
  }

  if (moveBoardId !== undefined && moveBoardId !== null && moveBoardId !== nextBoard) {
    if (nextParent) {
      throw new ServiceError("invalid", "A subtask follows its parent's board; move the parent instead");
    }
    const boardId = moveBoardId;
    await requireActiveBoard(ctx, boardId);
    let resolvedStageId: string;
    if (move.stageId != null) {
      const stageRow = await getStage(ctx, move.stageId);
      if (!stageRow || stageRow.boardId !== boardId) {
        throw new ServiceError("invalid", "stageId: that stage is not on this board");
      }
      resolvedStageId = move.stageId;
    } else {
      const first = await firstStage(ctx, boardId);
      if (!first) throw new ServiceError("conflict", "This board has no stages; add one first");
      if (first.boardId !== boardId) {
        throw new ServiceError("invalid", "stageId: that stage is not on this board");
      }
      resolvedStageId = first.id;
    }
    nextBoard = boardId;
    nextStage = resolvedStageId;
  } else if (move.stageId !== undefined && move.stageId !== null) {
    if (nextParent) throw new ServiceError("invalid", "A subtask has no stage; move its parent instead");
    const stage = await getStage(ctx, move.stageId);
    if (!stage || stage.boardId !== nextBoard) {
      throw new ServiceError("invalid", "stageId: that stage is not on this board");
    }
    nextStage = stage.id;
  }

  let droppedLabelIds: string[] = [];
  let propertyChanges: PropertyChangeMap = {};
  let dependencyChanges: DependencyChange[] = [];
  const boardChanged = nextBoard !== before.boardId;
  if (boardChanged) {
    const { ids, moved: movedRows } = await reassignBoardSubtree(ctx, id, nextBoard, nowIso);
    for (const moveRow of movedRows) {
      if (moveRow.taskId === id) continue;
      emitChange(ctx, {
        entity: "task",
        id: moveRow.taskId,
        boardId: nextBoard,
        fromBoardId: moveRow.fromBoardId,
        action: "updated",
      });
    }
    // Labels belong to their board, so a task moved to another board leaves its old labels behind.
    droppedLabelIds = [
      ...new Set(
        (
          await ctx.ws
            .select({ labelId: schema.taskLabels.labelId })
            .from(schema.taskLabels)
            .where(inArray(schema.taskLabels.taskId, ids))
        ).map((row) => row.labelId),
      ),
    ].sort();
    await ctx.ws.delete(schema.taskLabels).where(inArray(schema.taskLabels.taskId, ids));
    const migrated = await migrateTaskPropertyValues(ctx, ids, nextBoard);
    for (const taskId of ids) {
      const changes = migrated.get(taskId);
      if (!changes) continue;
      if (taskId === id) {
        propertyChanges = changes;
      } else {
        await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, taskId));
        emitChange(ctx, { entity: "task", id: taskId, boardId: nextBoard, action: "updated" });
        await logActivity(ctx, {
          taskId,
          boardId: nextBoard,
          action: "task.updated",
          details: { changes: { properties: changes } },
        });
      }
    }
    dependencyChanges = await removeCrossBoardDependencies(ctx, ids);
  }
  values.parentTaskId = nextParent;
  values.boardId = nextBoard;
  values.stageId = nextStage;
  const beforeNeighbour = move.beforeId != null ? await resolveTaskId(ctx, move.beforeId) : move.beforeId;
  const afterNeighbour = move.afterId != null ? await resolveTaskId(ctx, move.afterId) : move.afterId;
  if (beforeNeighbour != null || afterNeighbour != null) {
    if (move.position !== undefined) {
      throw new ServiceError("invalid", "position: pass beforeId/afterId or position, not both");
    }
    values.position = await relativePosition(
      ctx,
      { boardId: nextBoard, stageId: nextStage, parentTaskId: nextParent },
      id,
      beforeNeighbour,
      afterNeighbour,
    );
  } else if (move.position === undefined) {
    values.position = await endPosition(
      ctx,
      nextParent
        ? eq(A.parentTaskId, nextParent)
        : and(eq(A.boardId, nextBoard), nextStage ? eq(A.stageId, nextStage) : isNull(A.stageId)),
    );
  } else {
    values.position = move.position;
  }
  await ctx.ws.update(A).set(values).where(eq(A.id, id));
  const after = await rowById(ctx, id);
  const changes: Record<string, unknown> = diffTaskRows(before, after);
  if (Object.keys(propertyChanges).length) changes.properties = propertyChanges;
  if (Object.keys(changes).length && opts.announceRoot !== false) {
    emitChange(ctx, {
      entity: "task",
      id,
      boardId: after.boardId,
      ...(boardChanged ? { fromBoardId: before.boardId } : {}),
      action: "moved",
    });
    await logActivity(ctx, {
      taskId: id,
      boardId: after.boardId,
      action: "task.moved",
      details: {
        changes,
        ...(droppedLabelIds.length ? { droppedLabelIds } : {}),
      },
    });
  }
  return {
    row: after,
    fromBoardId: boardChanged ? before.boardId : null,
    droppedLabelIds,
    propertyChanges,
    dependencyChanges,
  };
}

/** Re-numbers top-level tasks of one stage or the children of one task. */
export async function reorderTasks(
  ctx: Ctx,
  ids: string[],
  opts: { parentTaskId?: string | null; stageId?: string | null } = {},
): Promise<void> {
  await tx(ctx, async (ctx) => {
    const rows: TaskRow[] = [];
    const wanted = new Set<string>();
    for (const raw of ids) wanted.add((await requireTaskRow(ctx, raw)).id);
    const locked = await lockTasks(ctx, [...wanted]);
    for (const id of wanted) {
      const row = locked.get(id);
      if (!row || row.deletedAt) throw new ServiceError("not_found", "Task not found");
      rows.push(row);
    }
    const first = rows[0];
    if (!first) return;
    if (rows.length !== ids.length) {
      throw new ServiceError("invalid", "ids: the list must contain every task in this list exactly once");
    }
    const parentTaskId =
      opts.parentTaskId !== undefined && opts.parentTaskId !== null
        ? (await requireTaskRow(ctx, opts.parentTaskId)).id
        : (opts.parentTaskId ?? null);
    const stageId = opts.stageId !== undefined ? opts.stageId : first.stageId;
    if (
      rows.some(
        (row) =>
          row.boardId !== first.boardId ||
          (row.parentTaskId ?? null) !== parentTaskId ||
          (row.stageId ?? null) !== (stageId ?? null),
      )
    ) {
      throw new ServiceError("invalid", "ids: the list must contain every task in this list exactly once");
    }
    const siblings = await siblingRows(ctx, { boardId: first.boardId, stageId, parentTaskId });
    if (siblings.length !== rows.length || rows.some((row) => !siblings.some((s) => s.id === row.id))) {
      throw new ServiceError("invalid", "ids: the list must contain every task in this list exactly once");
    }
    const boardId = first.boardId;
    const nowIso = ctx.now().toISOString();
    const changed: Array<{ id: string; position: number; boardId: string }> = [];
    for (const [i, row] of rows.entries()) {
      const position = (i + 1) * 1000;
      if (row.position === position) continue;
      changed.push({ id: row.id, position, boardId: row.boardId });
    }
    await updateTaskPositions(ctx, changed, nowIso);
    for (const row of changed) {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reordered" });
    }
    await logActivity(ctx, {
      boardId,
      action: "task.reordered",
      details: { ids: rows.map((row) => row.id) },
    });
  });
}

// ---------------------------------------------------------------------------
// duplicate
// ---------------------------------------------------------------------------

type DuplicateNode = {
  id: string;
  title: string | null;
  notes: string | null;
  boardId: string;
  stageId: string | null;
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
  depth: number;
};

async function liveSubtreeRows(ctx: Ctx, rootId: string): Promise<DuplicateNode[]> {
  const result = await ctx.ws.execute<Omit<DuplicateNode, "dueAt"> & { dueAt: string | Date | null }>(
    (workspaceId) => sql`
    with recursive d(id, depth) as (
      select id, 0 from tasks where workspace_id = ${workspaceId} and id = ${rootId} and deleted_at is null
      union
      select t.id, d.depth + 1 from tasks t join d on t.parent_task_id = d.id
      where t.workspace_id = ${workspaceId} and t.deleted_at is null and d.depth < ${MAX_DUPLICATE_SUBTREE}
    )
    select t.id, t.title, t.notes, t.board_id as "boardId", t.stage_id as "stageId", t.priority,
      t.due_date as "dueDate", t.due_at as "dueAt", t.remind_offset as "remindOffset",
      t.recurrence, t.recurrence_day as "recurrenceDay", t.recurrence_clock as "recurrenceClock",
      t.parent_task_id as "parentTaskId", t.position, t.assignee_id as "assigneeId", d.depth
    from tasks t join d on d.id = t.id
    where t.workspace_id = ${workspaceId}
    order by d.depth, t.position, t.created_at, t.id collate "C"
    limit ${MAX_DUPLICATE_SUBTREE + 1}
  `,
  );
  return result.rows.map((row) => ({
    ...row,
    dueAt: row.dueAt == null ? null : new Date(row.dueAt).toISOString(),
  }));
}

export type DuplicateTaskResult = { task: Task; subtasks: number };

/** Copies a task and its whole live subtree directly after the original. */
export async function duplicateTask(ctx: Ctx, idOrIdentifier: string): Promise<DuplicateTaskResult> {
  return await tx(ctx, async (ctx) => {
    const root = await lockTask(ctx, idOrIdentifier, { board: "change" });
    const nodes = await liveSubtreeRows(ctx, root.id);
    if (nodes.length > MAX_DUPLICATE_SUBTREE) {
      throw new ServiceError(
        "invalid",
        `duplicate: this task's subtree has more than ${MAX_DUPLICATE_SUBTREE} live tasks; the limit is ${MAX_DUPLICATE_SUBTREE}`,
      );
    }
    const position = await positionAfterRow(ctx, root, root.id);
    const nodeIds = nodes.map((node) => node.id);
    const enabledAssignees = await activeUsers(
      ctx,
      nodes.map((node) => node.assigneeId).filter((id): id is string => Boolean(id)),
    );
    const labelsByTask = new Map<string, string[]>();
    const propertiesByTask = new Map<string, Array<{ propertyId: string; value: unknown }>>();
    const mentionsByTask = new Map<string, Array<{ targetTaskId: string; text: string }>>();
    for (const chunk of chunks(nodeIds)) {
      const labelRows = await ctx.ws
        .select({ taskId: schema.taskLabels.taskId, labelId: schema.taskLabels.labelId })
        .from(schema.taskLabels)
        .where(inArray(schema.taskLabels.taskId, chunk));
      for (const row of labelRows) {
        const list = labelsByTask.get(row.taskId);
        if (list) list.push(row.labelId);
        else labelsByTask.set(row.taskId, [row.labelId]);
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
      for (const row of propertyRows) {
        const list = propertiesByTask.get(row.taskId);
        const item = { propertyId: row.propertyId, value: row.value };
        if (list) list.push(item);
        else propertiesByTask.set(row.taskId, [item]);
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
      for (const row of mentionRows) {
        const list = mentionsByTask.get(row.sourceTaskId);
        const item = { targetTaskId: row.targetTaskId, text: row.text };
        if (list) list.push(item);
        else mentionsByTask.set(row.sourceTaskId, [item]);
      }
    }
    for (const labels of labelsByTask.values()) labels.sort();

    const boards = [...new Set(nodes.map((node) => node.boardId))];
    const numbersByBoard = new Map<string, number[]>();
    for (const boardId of boards) {
      const count = nodes.filter((node) => node.boardId === boardId).length;
      numbersByBoard.set(boardId, await allocateTaskNumbers(ctx, boardId, count));
    }
    const usedByBoard = new Map<string, number>();

    const newOf = new Map<string, string>();
    const taskRows: NewRow<typeof A>[] = [];
    const labelRows: NewRow<typeof schema.taskLabels>[] = [];
    const propertyRows: NewRow<typeof schema.taskPropertyValues>[] = [];
    const mentionRows: NewRow<typeof schema.taskMentions>[] = [];
    const activityRows: NewRow<typeof schema.taskActivity>[] = [];
    const changes: { id: string; boardId: string }[] = [];
    const now = ctx.now();
    const nowIso = now.toISOString();
    for (const node of nodes) {
      const newId = randomUUID();
      const isRoot = node.id === root.id;
      const parentTaskId = isRoot ? root.parentTaskId : (newOf.get(node.parentTaskId ?? "") ?? null);
      const nodeDue = dueFieldsOf(node);
      const reminder = reminderStateFor(ctx, nodeDue.dueAt, nodeDue.dueAt ? node.remindOffset : null, now);
      const title = validateTitle(node.title);
      const numbers = numbersByBoard.get(node.boardId) ?? [];
      const index = usedByBoard.get(node.boardId) ?? 0;
      const number = numbers[index];
      usedByBoard.set(node.boardId, index + 1);
      if (number === undefined) throw new ServiceError("not_found", "Board not found");
      const copiedAssignee =
        node.assigneeId && enabledAssignees.has(node.assigneeId) ? node.assigneeId : null;
      const copiedAssigneeRef = copiedAssignee ? enabledAssignees.get(copiedAssignee) : undefined;
      const assignment = assignmentColumnsFor(ctx, copiedAssignee, nowIso);
      taskRows.push({
        id: newId,
        number,
        title,
        notes: node.notes,
        boardId: node.boardId,
        stageId: isRoot ? root.stageId : null,
        status: "open",
        priority: node.priority,
        ...dueColumns(nodeDue.dueAt, nodeDue.dueHasTime),
        remindOffset: node.remindOffset,
        remindedAt: reminder.remindedAt,
        reminderSeenAt: reminder.reminderSeenAt,
        recurrence: node.recurrence,
        recurrenceDay: node.recurrenceDay,
        recurrenceClock: node.recurrenceClock,
        parentTaskId,
        position: isRoot ? position : node.position,
        completedAt: null,
        assigneeId: copiedAssignee,
        ...assignment,
        createdBy: ctx.actor,
        createdByUserId: ctx.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      newOf.set(node.id, newId);
      for (const labelId of labelsByTask.get(node.id) ?? []) {
        labelRows.push({ taskId: newId, labelId });
      }
      for (const property of propertiesByTask.get(node.id) ?? []) {
        propertyRows.push({ taskId: newId, propertyId: property.propertyId, value: property.value });
      }
      for (const mention of (mentionsByTask.get(node.id) ?? []).slice(0, 50)) {
        mentionRows.push({
          id: randomUUID(),
          sourceTaskId: newId,
          sourceCommentId: null,
          targetTaskId: mention.targetTaskId,
          text: mention.text,
          actor: ctx.actor,
          userId: ctx.userId,
          createdAt: nowIso,
        });
      }
      activityRows.push({
        id: randomUUID(),
        taskId: newId,
        boardId: node.boardId,
        action: "task.created",
        actor: ctx.actor,
        userId: ctx.userId,
        details: {
          title,
          ...(copiedAssigneeRef
            ? {
                assigneeId: copiedAssignee,
                assignee: { id: copiedAssigneeRef.id, username: copiedAssigneeRef.username },
              }
            : {}),
        },
        batchId: null,
        at: ctx.now().toISOString(),
      });
      changes.push({ id: newId, boardId: node.boardId });
    }
    await insertMany(ctx, A, taskRows);
    await insertMany(ctx, schema.taskLabels, labelRows);
    await insertMany(ctx, schema.taskPropertyValues, propertyRows);
    await insertMany(ctx, schema.taskMentions, mentionRows);
    await copyTaskFiles(ctx, newOf);
    await insertMany(ctx, schema.taskActivity, activityRows);
    for (const change of changes) {
      emitChange(ctx, { entity: "task", id: change.id, boardId: change.boardId, action: "created" });
    }
    const rootCopyId = newOf.get(root.id);
    const copyRow = rootCopyId ? await rowById(ctx, rootCopyId) : null;
    if (!copyRow) throw new ServiceError("not_found", "Task not found");
    return { task: await taskDto(ctx, copyRow), subtasks: nodes.length - 1 };
  });
}

// ---------------------------------------------------------------------------
// delete / restore
// ---------------------------------------------------------------------------

export async function deleteTask(ctx: Ctx, idOrIdentifier: string): Promise<boolean> {
  return await tx(ctx, async (ctx) => {
    const [row] = await lockSubtree(ctx, idOrIdentifier);
    const deleted = await softDelete(ctx, "task", row.id);
    if (deleted) {
      await logActivity(ctx, { taskId: row.id, boardId: row.boardId, action: "task.deleted" });
    }
    return deleted;
  });
}

export async function restoreTask(ctx: Ctx, idOrIdentifier: string) {
  return await tx(ctx, async (ctx) => {
    const id = await resolveTaskId(ctx, idOrIdentifier, { includeTrashed: true });
    return await restoreBatch(ctx, batchIdOf("task", id));
  });
}

/**
 * Clears the "Assigned to you" notice for the caller's own open tasks. Pure read state: it
 * does not touch updatedAt or log activity. Idempotent; returns the ids that changed.
 */
export async function markAssignmentsSeen(ctx: Ctx, ids: string[]): Promise<string[]> {
  return await tx(ctx, async (ctx) => {
    if (!ctx.userId) throw new ServiceError("forbidden", "An account is needed to mark assignments seen");
    const userId = ctx.userId;
    const unique = [...new Set(ids)];
    const rows = await lockTasks(ctx, unique);
    const nowIso = ctx.now().toISOString();
    const seen: string[] = [];
    for (const id of unique) {
      const row = rows.get(id);
      if (!row || row.deletedAt || row.assigneeId !== userId || row.assignmentSeenAt) continue;
      await ctx.ws.update(A).set({ assignmentSeenAt: nowIso }).where(eq(A.id, id));
      emitChange(ctx, {
        entity: "task",
        id: row.id,
        boardId: row.boardId,
        action: "assignment_seen",
        audience: { userIds: [userId] },
      });
      seen.push(row.id);
    }
    return seen;
  });
}

// ---------------------------------------------------------------------------
// subtasks / tree / breadcrumb
// ---------------------------------------------------------------------------

/** Direct children in position order, each with its own descendant progress. */
export async function listSubtasks(ctx: Ctx, taskId: string): Promise<Task[]> {
  return await snapshot(ctx, async (ctx) => {
    const id = await resolveTaskId(ctx, taskId);
    const rows = await ctx.ws
      .select()
      .from(A)
      .where(and(eq(A.parentTaskId, id), liveTask))
      .orderBy(asc(A.position), asc(A.createdAt), sql`${A.id} collate "C" asc`);
    return await tasksDto(ctx, rows);
  });
}

export type TaskTreeNode = Task & { subtasks: TaskTreeNode[] };

export async function taskTree(ctx: Ctx, taskId: string, maxDepth = 20): Promise<TaskTreeNode[]> {
  return await snapshot(ctx, (ctx) => readTaskTree(ctx, taskId, maxDepth));
}

async function readTaskTree(ctx: Ctx, taskId: string, maxDepth: number): Promise<TaskTreeNode[]> {
  const id = await resolveTaskId(ctx, taskId);
  const descendants = maxDepth > 0 ? await taskDescendantIds(ctx, id) : [];
  const rows = descendants.length
    ? await ctx.ws
        .select()
        .from(A)
        .where(and(liveTask, inArray(A.id, descendants)))
        .orderBy(asc(A.position), asc(A.createdAt), sql`${A.id} collate "C" asc`)
    : [];
  const childrenOf = new Map<string, (typeof A.$inferSelect)[]>();
  for (const row of rows) {
    if (!row.parentTaskId) continue;
    const list = childrenOf.get(row.parentTaskId);
    if (list) list.push(row);
    else childrenOf.set(row.parentTaskId, [row]);
  }
  const rc = await loadReadContext(ctx, rows);
  const build = (parentId: string, depth: number): TaskTreeNode[] => {
    if (depth >= maxDepth) return [];
    return (childrenOf.get(parentId) ?? []).map((row) => ({
      ...toTask(ctx, row, rc),
      subtasks: build(row.id, depth + 1),
    }));
  };
  return build(id, 0);
}

export type TaskBreadcrumbItem = { id: string; title: string | null; identifier: string };

/** Ancestors root first, for the pane's breadcrumb. */
export async function taskBreadcrumb(ctx: Ctx, idOrIdentifier: string): Promise<TaskBreadcrumbItem[]> {
  const id = await resolveTaskId(ctx, idOrIdentifier);
  const result = await ctx.ws.execute<{
    id: string;
    title: string | null;
    boardId: string;
    number: number;
    depth: number;
  }>(
    (workspaceId) => sql`
    with recursive up(start, id, parent, title, board_id, number, depth) as (
      select t.id, t.id, t.parent_task_id, t.title, t.board_id, t.number, 0
      from tasks t where t.workspace_id = ${workspaceId} and t.id = ${id}
      union
      select up.start, p.id, p.parent_task_id, p.title, p.board_id, p.number, up.depth + 1
      from tasks p join up on p.id = up.parent
      where p.workspace_id = ${workspaceId}
    )
    select id, title, board_id as "boardId", number, depth from up where depth > 0 order by depth desc
  `,
  );
  const rows = result.rows;
  const keys = await boardKeysFor(
    ctx,
    rows.map((r) => r.boardId),
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    identifier: taskIdentifierOf(keys.get(r.boardId) ?? "TSK", r.number),
  }));
}
