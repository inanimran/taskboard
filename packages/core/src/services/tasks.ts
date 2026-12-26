import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { parseTaskIdentifier, taskIdentifierOf } from "../identifiers";
import { normalizeTaskDue, recurrenceDayFor, validateRemindOffset } from "../recurrence";
import { clockOf } from "../time";
import { logActivity, logNotesSaveActivity } from "./activity";
import {
  ensureDefaultBoard,
  firstStage,
  getDefaultBoardId,
  requireActiveBoard,
  resolveBoardId,
} from "./boards";
import {
  type DependencyChange,
  emitDependencyNeighborUpdates,
  planDependencyChange,
  removeCrossBoardDependencies,
  writeDependencyChange,
} from "./dependencies";
import { taskLabelIds, validateLabelIds } from "./labels";
import { copyTaskMentions, syncMentions } from "./mentions";
import {
  applyTaskProperties,
  copyTaskPropertyValues,
  migrateTaskPropertyValues,
  type PropertyChangeMap,
} from "./properties";
import { reminderStateAfterEdit, reminderStateFor } from "./reminders";
import {
  diff,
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
import { allocateTaskNumber, boardKeysFor } from "./taskIdentifiers";
import {
  endPosition,
  findTaskRowByIdentifier,
  inSubtree,
  positionAfterRow,
  relativePosition,
  requireTaskRow,
  resolveTaskId,
  siblingRows,
  taskDescendantIds,
  taskNumberFree,
} from "./taskRows";
import { batchIdOf, restoreBatch, softDelete } from "./trash";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

function rowById(ctx: Ctx, id: string): typeof A.$inferSelect {
  const row = ctx.db.select().from(A).where(eq(A.id, id)).get();
  if (!row) throw new ServiceError("not_found", "Task not found");
  return row;
}

/** A task that is not in the trash, or a resolved id lookup. */
export function getTask(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: { includeTrashed?: boolean } = {},
): Task | null {
  const id = resolveTaskId(ctx, idOrIdentifier, opts);
  const row = ctx.db
    .select()
    .from(A)
    .where(and(eq(A.id, id), ...(opts.includeTrashed ? [] : [liveTask])))
    .get();
  return row ? taskDto(ctx, row) : null;
}

/** Resolves a typed identifier (`WEB-12`, `web12`, `web 12`) to a live task, trashed optionally. */
export function findTaskByIdentifier(
  ctx: Ctx,
  raw: string,
  opts: { includeTrashed?: boolean } = {},
): Task | null {
  if (parseTaskIdentifier(raw) === null) return null;
  const row = findTaskRowByIdentifier(ctx, raw, opts);
  return row ? taskDto(ctx, row) : null;
}

function boardForNewTask(
  ctx: Ctx,
  input: NewTask,
  parent: typeof A.$inferSelect | null,
): { boardId: string; stageId: string | null } {
  if (parent) {
    requireActiveBoard(ctx, parent.boardId);
    return { boardId: parent.boardId, stageId: null };
  }
  const boardId = input.boardId
    ? (resolveBoardId(ctx, input.boardId) ?? input.boardId)
    : (getDefaultBoardId(ctx) ?? ensureDefaultBoard(ctx).id);
  requireActiveBoard(ctx, boardId);
  if (input.stageId) {
    const stage = getStage(ctx, input.stageId);
    if (!stage || stage.boardId !== boardId) {
      throw new ServiceError("invalid", "stageId: that stage is not on this board");
    }
    return { boardId, stageId: stage.id };
  }
  const first = firstStage(ctx, boardId);
  if (!first) throw new ServiceError("conflict", "This board has no stages; add one first");
  return { boardId, stageId: first.id };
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
  /** Labels to attach atomically; each must belong to the task's board. */
  labelIds?: string[];
  /** Property values keyed by property id or exact property name. */
  properties?: Record<string, unknown>;
  /** Tasks this task waits for, as ids or identifiers; the full list. */
  dependsOn?: string[];
};

export function createTask(ctx: Ctx, input: NewTask): Task {
  return tx(ctx, () => {
    const parent = input.parentTaskId ? requireTaskRow(ctx, input.parentTaskId) : null;
    const { boardId, stageId } = boardForNewTask(ctx, input, parent);
    const labelIds = input.labelIds?.length ? validateLabelIds(ctx, boardId, input.labelIds) : [];
    const due = normalizeTaskDue(input.dueAt, ctx.tz);
    const title = validateTitle(input.title);
    const remindOffset = validateRemindOffset(input.remindOffset);
    if (remindOffset !== null && !due.dueAt) {
      throw new ServiceError("invalid", "Set a due date to get a reminder");
    }
    const recurrence = validateRecurrence(input.recurrence, due.dueAt);
    const recurrenceDay = due.dueAt
      ? recurrenceDayFor(recurrence ?? "", "", due.dueAt, "", null, ctx.tz)
      : null;
    const recurrenceClock = recurrence && due.dueHasTime ? clockOf(due.dueAt, ctx.tz) : null;
    const status = input.status === "done" ? "done" : "open";
    const now = ctx.now();
    const nowIso = now.toISOString();
    const reminder = reminderStateFor(ctx, due.dueAt, due.dueAt ? remindOffset : null, now);
    const id = randomUUID();
    const position =
      input.position ??
      endPosition(
        ctx,
        parent
          ? eq(A.parentTaskId, parent.id)
          : and(eq(A.boardId, boardId), stageId ? eq(A.stageId, stageId) : isNull(A.stageId)),
      );
    const number = allocateTaskNumber(ctx, boardId);
    const notes = normalizeNotes(input.notes);
    ctx.db
      .insert(A)
      .values({
        id,
        number,
        title,
        notes,
        boardId,
        stageId,
        status,
        priority: validatePriority(input.priority),
        dueAt: due.dueAt,
        dueHasTime: due.dueHasTime,
        remindOffset: due.dueAt ? remindOffset : null,
        remindedAt: reminder.remindedAt,
        reminderSeenAt: reminder.reminderSeenAt,
        recurrence,
        recurrenceDay,
        recurrenceClock,
        parentTaskId: parent?.id ?? null,
        position,
        completedAt: status === "done" ? nowIso : null,
        createdBy: ctx.actor,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    syncMentions(ctx, id, null, notes);
    for (const labelId of [...labelIds].sort()) {
      ctx.db.insert(schema.taskLabels).values({ taskId: id, labelId }).run();
    }
    const applied = applyTaskProperties(ctx, boardId, id, input.properties);
    const rowBeforeDeps = rowById(ctx, id);
    if (input.dependsOn?.length) {
      const change = planDependencyChange(ctx, rowBeforeDeps, { dependsOn: input.dependsOn });
      writeDependencyChange(ctx, rowBeforeDeps, change, { emit: false });
    }
    const row = rowById(ctx, id);
    emitChange(ctx, { entity: "task", id, boardId, action: "created" });
    if (labelIds.length) {
      logActivity(ctx, {
        taskId: id,
        boardId,
        action: "task.labels_set",
        details: { from: [], to: [...labelIds].sort() },
      });
    }
    if (applied.changed) {
      logActivity(ctx, {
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
    logActivity(ctx, { taskId: id, boardId, action: "task.created", details: { title: row.title } });
    return taskDto(ctx, row);
  });
}

export type TaskPatchExpected = {
  title?: string | null;
  notes?: string | null;
};

export type TaskPatch = {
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
  /** Text values the editor started from; mismatches fail with `stale_write` before any change. */
  expected?: TaskPatchExpected;
};

/**
 * Updates a task's own fields. Moving stage/board/parent goes through the same positioning logic as
 * `moveTask`; completion stays in `completeTask`/`reopenTask` so descendants and recurrence stay right.
 */
export function updateTask(ctx: Ctx, idOrIdentifier: string, patch: TaskPatch): Task {
  return tx(ctx, () => taskDto(ctx, updateTaskInTx(ctx, idOrIdentifier, patch)));
}

/** The update itself, returning the stored row; callers inside a transaction avoid building the DTO. */
export function updateTaskInTx(ctx: Ctx, idOrIdentifier: string, patch: TaskPatch): typeof A.$inferSelect {
  const before = requireTaskRow(ctx, idOrIdentifier);
  const id = before.id;
  const values: Partial<typeof A.$inferInsert> = {};
  if (patch.title !== undefined) values.title = validateTitle(patch.title);
  if (patch.notes !== undefined) values.notes = normalizeNotes(patch.notes);

  if (patch.expected) {
    const stale: ("title" | "notes")[] = [];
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
      throw new ServiceError("stale_write", "Task text changed since you started editing", {
        task: taskDto(ctx, before),
      });
    }
  }

  if (patch.priority !== undefined) values.priority = validatePriority(patch.priority);

  if (patch.dueAt !== undefined) {
    const due = normalizeTaskDue(patch.dueAt !== undefined ? patch.dueAt : before.dueAt, ctx.tz);
    values.dueAt = due.dueAt;
    values.dueHasTime = due.dueHasTime;
    if (patch.recurrence !== undefined) {
      values.recurrence = validateRecurrence(patch.recurrence, due.dueAt);
      values.recurrenceDay = due.dueAt
        ? recurrenceDayFor(
            values.recurrence ?? "",
            before.recurrence ?? "",
            due.dueAt,
            before.dueAt ?? "",
            before.recurrenceDay,
            ctx.tz,
          )
        : null;
    } else if (before.recurrence) {
      values.recurrenceDay = due.dueAt
        ? recurrenceDayFor(
            before.recurrence,
            before.recurrence,
            due.dueAt,
            before.dueAt ?? "",
            before.recurrenceDay,
            ctx.tz,
          )
        : null;
    }
    const rule = values.recurrence !== undefined ? values.recurrence : before.recurrence;
    const sameInstant = due.dueAt === before.dueAt;
    const clock =
      sameInstant && before.recurrence !== null ? before.recurrenceClock : clockOf(due.dueAt, ctx.tz);
    values.recurrenceClock = rule && due.dueHasTime ? clock : null;
    if (!due.dueAt) {
      values.remindOffset = null;
      if (patch.recurrence === undefined && before.recurrence) {
        values.recurrence = null;
        values.recurrenceDay = null;
      }
    }
  }

  if (patch.remindOffset !== undefined) {
    const effectiveDue = values.dueAt !== undefined ? values.dueAt : before.dueAt;
    if (patch.remindOffset !== null && !effectiveDue) {
      throw new ServiceError("invalid", "Set a due date to get a reminder");
    }
    values.remindOffset = validateRemindOffset(patch.remindOffset);
  }

  if (patch.recurrence !== undefined && patch.dueAt === undefined) {
    values.recurrence = validateRecurrence(patch.recurrence, before.dueAt);
    values.recurrenceDay = before.dueAt
      ? recurrenceDayFor(
          values.recurrence ?? "",
          before.recurrence ?? "",
          before.dueAt,
          before.dueAt,
          before.recurrenceDay,
          ctx.tz,
        )
      : null;
    const kept = before.recurrence !== null ? before.recurrenceClock : clockOf(before.dueAt, ctx.tz);
    values.recurrenceClock = values.recurrence && before.dueHasTime ? kept : null;
  }

  if (patch.dueAt !== undefined || patch.remindOffset !== undefined) {
    const nextDue = values.dueAt !== undefined ? values.dueAt : before.dueAt;
    const nextOffset = values.remindOffset !== undefined ? values.remindOffset : before.remindOffset;
    const reminder = reminderStateAfterEdit(ctx, before, nextDue, nextOffset, ctx.now());
    if (reminder) {
      values.remindedAt = reminder.remindedAt;
      values.reminderSeenAt = reminder.reminderSeenAt;
    }
  }

  const nowIso = ctx.now().toISOString();
  if (Object.keys(values).length) {
    values.updatedAt = nowIso;
    ctx.db.update(A).set(values).where(eq(A.id, id)).run();
  }

  let normalizedParent = patch.parentTaskId;
  if (normalizedParent !== undefined && normalizedParent !== null) {
    normalizedParent = requireTaskRow(ctx, normalizedParent).id;
  }
  const normalizedBoardId =
    patch.boardId === undefined || patch.boardId === null
      ? patch.boardId
      : (resolveBoardId(ctx, patch.boardId) ?? patch.boardId);
  const moved =
    (normalizedParent !== undefined && normalizedParent !== before.parentTaskId) ||
    (normalizedBoardId !== undefined && normalizedBoardId !== before.boardId) ||
    (patch.stageId !== undefined && patch.stageId !== before.stageId) ||
    patch.position !== undefined;
  let after: typeof A.$inferSelect;
  let moveInfo: MoveOutcome | null = null;
  if (moved) {
    moveInfo = moveTaskInTx(
      ctx,
      id,
      {
        parentTaskId: normalizedParent,
        boardId: normalizedBoardId,
        stageId: patch.stageId,
        position: patch.position,
      },
      { announceRoot: false },
    );
    after = moveInfo.row;
  } else {
    after = rowById(ctx, id);
  }
  let propertyChanges: PropertyChangeMap = moveInfo?.propertyChanges ?? {};
  if (patch.properties !== undefined) {
    const applied = applyTaskProperties(ctx, after.boardId, id, patch.properties);
    propertyChanges = { ...propertyChanges, ...applied.changes };
    if (applied.changed) {
      const nowIso = ctx.now().toISOString();
      ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, id)).run();
      after = rowById(ctx, id);
    }
  }
  if (
    patch.dependsOn !== undefined ||
    patch.addDependsOn !== undefined ||
    patch.removeDependsOn !== undefined
  ) {
    const current = rowById(ctx, id);
    const change = planDependencyChange(ctx, current, {
      dependsOn: patch.dependsOn,
      addDependsOn: patch.addDependsOn,
      removeDependsOn: patch.removeDependsOn,
    });
    writeDependencyChange(ctx, current, change);
    after = rowById(ctx, id);
  }
  if (before.notes !== after.notes) syncMentions(ctx, id, null, after.notes);
  const changes: Record<string, unknown> = diff(before, after);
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
      logNotesSaveActivity(
        ctx,
        id,
        after.boardId,
        typeof change.from === "string" ? change.from : null,
        typeof change.to === "string" ? change.to : null,
      );
    } else {
      logActivity(ctx, {
        taskId: id,
        boardId: after.boardId,
        action: moved ? "task.moved" : "task.updated",
        details: {
          changes,
          ...(moveInfo?.droppedLabelIds.length ? { droppedLabelIds: moveInfo.droppedLabelIds } : {}),
        },
      });
    }
  }
  if (before.title !== after.title || before.status !== after.status || before.stageId !== after.stageId) {
    emitDependencyNeighborUpdates(ctx, [id]);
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

export function moveTask(ctx: Ctx, idOrIdentifier: string, move: TaskMove): Task {
  return tx(ctx, () => taskDto(ctx, moveTaskInTx(ctx, idOrIdentifier, move).row));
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
function reassignBoardSubtree(
  ctx: Ctx,
  rootId: string,
  nextBoardId: string,
  nowIso: string,
  opts: { preferredNumbers?: Map<string, number> } = {},
): { ids: string[]; moved: BoardMoveRow[] } {
  const ids = [rootId, ...taskDescendantIds(ctx, rootId)];
  const rows = ctx.db
    .select({ id: A.id, boardId: A.boardId, number: A.number })
    .from(A)
    .where(inArray(A.id, ids))
    .all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const moved: BoardMoveRow[] = [];
  for (const taskId of [...new Set(ids)]) {
    const row = byId.get(taskId);
    if (!row) continue;
    const preferred = opts.preferredNumbers?.get(taskId);
    const nextNumber =
      preferred !== undefined && taskNumberFree(ctx, nextBoardId, preferred)
        ? preferred
        : allocateTaskNumber(ctx, nextBoardId);
    ctx.db
      .insert(schema.taskOldIdentifiers)
      .values({
        boardId: row.boardId,
        number: row.number,
        taskId,
        movedAt: nowIso,
      })
      .onConflictDoNothing()
      .run();
    ctx.db
      .update(A)
      .set({ boardId: nextBoardId, number: nextNumber, updatedAt: nowIso })
      .where(eq(A.id, taskId))
      .run();
    moved.push({
      taskId,
      fromBoardId: row.boardId,
      fromNumber: row.number,
      toBoardId: nextBoardId,
      toNumber: nextNumber,
    });
  }
  return { ids: [...new Set(ids)], moved };
}

/**
 * Restores a subtree moved by a bulk batch back to the old board. Tasks recorded in the batch keep
 * their original numbers where free; descendants added or trashed since get fresh numbers and the
 * normal move's label, property and dependency cleanup.
 */
export function undoBoardMoveInTx(
  ctx: Ctx,
  rootId: string,
  targetBoardId: string,
  opts: { originalNumbers: Map<string, number>; recordedIds: Set<string>; nowIso: string },
): BoardMoveRow[] {
  const allIds = [rootId, ...taskDescendantIds(ctx, rootId)];
  const unrecorded = [...new Set(allIds)].filter((taskId) => !opts.recordedIds.has(taskId));
  if (unrecorded.length) {
    ctx.db.delete(schema.taskLabels).where(inArray(schema.taskLabels.taskId, unrecorded)).run();
  }
  const preferredNumbers = new Map<string, number>();
  for (const taskId of [...new Set(allIds)]) {
    if (!opts.recordedIds.has(taskId)) continue;
    const original = opts.originalNumbers.get(taskId);
    if (original !== undefined) preferredNumbers.set(taskId, original);
  }
  const { moved } = reassignBoardSubtree(ctx, rootId, targetBoardId, opts.nowIso, {
    preferredNumbers,
  });
  if (unrecorded.length) {
    migrateTaskPropertyValues(ctx, unrecorded, targetBoardId);
  }
  removeCrossBoardDependencies(ctx, [...new Set(allIds)]);
  return moved;
}

function moveTaskInTx(
  ctx: Ctx,
  idOrIdentifier: string,
  move: TaskMove,
  opts: { announceRoot?: boolean } = {},
): MoveOutcome {
  const before = requireTaskRow(ctx, idOrIdentifier);
  const id = before.id;
  const nowIso = ctx.now().toISOString();
  const values: Partial<typeof A.$inferInsert> = { updatedAt: nowIso };
  const moveBoardId =
    move.boardId === undefined || move.boardId === null
      ? move.boardId
      : (resolveBoardId(ctx, move.boardId) ?? move.boardId);
  let nextParent = before.parentTaskId;
  let nextBoard = before.boardId;
  let nextStage = before.stageId;

  if (move.parentTaskId !== undefined) {
    if (move.parentTaskId === null) {
      nextParent = null;
      const boardId = moveBoardId ?? before.boardId;
      requireActiveBoard(ctx, boardId);
      const stage = move.stageId ?? before.stageId ?? firstStage(ctx, boardId)?.id ?? null;
      if (!stage) throw new ServiceError("conflict", "This board has no stages; add one first");
      const stageRow = getStage(ctx, stage);
      if (!stageRow || stageRow.boardId !== boardId) {
        throw new ServiceError("invalid", "stageId: that stage is not on this board");
      }
      nextBoard = boardId;
      nextStage = stage;
    } else {
      const parent = requireTaskRow(ctx, move.parentTaskId);
      if (parent.id === id || inSubtree(ctx, id, parent.id)) {
        throw new ServiceError("invalid", "A task cannot move under itself or one of its subtasks");
      }
      requireActiveBoard(ctx, parent.boardId);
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
    requireActiveBoard(ctx, boardId);
    const stage = move.stageId ?? firstStage(ctx, boardId)?.id ?? null;
    if (!stage) throw new ServiceError("conflict", "This board has no stages; add one first");
    const stageRow = getStage(ctx, stage);
    if (!stageRow || stageRow.boardId !== boardId) {
      throw new ServiceError("invalid", "stageId: that stage is not on this board");
    }
    nextBoard = boardId;
    nextStage = stage;
  } else if (move.stageId !== undefined && move.stageId !== null) {
    if (nextParent) throw new ServiceError("invalid", "A subtask has no stage; move its parent instead");
    const stage = getStage(ctx, move.stageId);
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
    const { ids, moved: movedRows } = reassignBoardSubtree(ctx, id, nextBoard, nowIso);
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
        ctx.db
          .select({ labelId: schema.taskLabels.labelId })
          .from(schema.taskLabels)
          .where(inArray(schema.taskLabels.taskId, ids))
          .all()
          .map((row) => row.labelId),
      ),
    ].sort();
    ctx.db.delete(schema.taskLabels).where(inArray(schema.taskLabels.taskId, ids)).run();
    const migrated = migrateTaskPropertyValues(ctx, ids, nextBoard);
    for (const taskId of ids) {
      const changes = migrated.get(taskId);
      if (!changes) continue;
      if (taskId === id) {
        propertyChanges = changes;
      } else {
        ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, taskId)).run();
        emitChange(ctx, { entity: "task", id: taskId, boardId: nextBoard, action: "updated" });
        logActivity(ctx, {
          taskId,
          boardId: nextBoard,
          action: "task.updated",
          details: { changes: { properties: changes } },
        });
      }
    }
    dependencyChanges = removeCrossBoardDependencies(ctx, ids);
  }
  values.parentTaskId = nextParent;
  values.boardId = nextBoard;
  values.stageId = nextStage;
  const beforeNeighbour = move.beforeId != null ? resolveTaskId(ctx, move.beforeId) : move.beforeId;
  const afterNeighbour = move.afterId != null ? resolveTaskId(ctx, move.afterId) : move.afterId;
  if (beforeNeighbour != null || afterNeighbour != null) {
    if (move.position !== undefined) {
      throw new ServiceError("invalid", "position: pass beforeId/afterId or position, not both");
    }
    values.position = relativePosition(
      ctx,
      siblingRows(ctx, nextBoard, nextStage, nextParent),
      id,
      beforeNeighbour,
      afterNeighbour,
    );
  } else if (move.position === undefined) {
    values.position = endPosition(
      ctx,
      nextParent
        ? eq(A.parentTaskId, nextParent)
        : and(eq(A.boardId, nextBoard), nextStage ? eq(A.stageId, nextStage) : isNull(A.stageId)),
    );
  } else {
    values.position = move.position;
  }
  ctx.db.update(A).set(values).where(eq(A.id, id)).run();
  const after = rowById(ctx, id);
  const changes: Record<string, unknown> = diff(before, after);
  if (Object.keys(propertyChanges).length) changes.properties = propertyChanges;
  if (Object.keys(changes).length && opts.announceRoot !== false) {
    emitChange(ctx, {
      entity: "task",
      id,
      boardId: after.boardId,
      ...(boardChanged ? { fromBoardId: before.boardId } : {}),
      action: "moved",
    });
    logActivity(ctx, {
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
export function reorderTasks(
  ctx: Ctx,
  ids: string[],
  opts: { parentTaskId?: string | null; stageId?: string | null } = {},
): void {
  tx(ctx, () => {
    const rows: TaskRow[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
      const row = requireTaskRow(ctx, raw);
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
      }
    }
    const first = rows[0];
    if (!first) return;
    if (rows.length !== ids.length) {
      throw new ServiceError("invalid", "ids: the list must contain every task in this list exactly once");
    }
    const parentTaskId =
      opts.parentTaskId !== undefined && opts.parentTaskId !== null
        ? requireTaskRow(ctx, opts.parentTaskId).id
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
    const siblings = siblingRows(ctx, first.boardId, stageId, parentTaskId);
    if (siblings.length !== rows.length || rows.some((row) => !siblings.some((s) => s.id === row.id))) {
      throw new ServiceError("invalid", "ids: the list must contain every task in this list exactly once");
    }
    const boardId = first.boardId;
    const nowIso = ctx.now().toISOString();
    rows.forEach((row, i) => {
      const position = (i + 1) * 1000;
      if (row.position === position) return;
      ctx.db.update(A).set({ position, updatedAt: nowIso }).where(eq(A.id, row.id)).run();
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reordered" });
    });
    logActivity(ctx, { boardId, action: "task.reordered", details: { ids: rows.map((row) => row.id) } });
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
  dueAt: string | null;
  dueHasTime: boolean | number;
  remindOffset: number | null;
  recurrence: string | null;
  recurrenceDay: number | null;
  recurrenceClock: string | null;
  parentTaskId: string | null;
  position: number;
  depth: number;
};

function liveSubtreeRows(ctx: Ctx, rootId: string): DuplicateNode[] {
  return ctx.db.all<DuplicateNode>(sql`
    with recursive d(id, depth) as (
      select id, 0 from tasks where id = ${rootId} and deleted_at is null
      union
      select t.id, d.depth + 1 from tasks t join d on t.parent_task_id = d.id
      where t.deleted_at is null and d.depth < ${MAX_DUPLICATE_SUBTREE}
    )
    select t.id, t.title, t.notes, t.board_id as boardId, t.stage_id as stageId, t.priority,
      t.due_at as dueAt, t.due_has_time as dueHasTime, t.remind_offset as remindOffset,
      t.recurrence, t.recurrence_day as recurrenceDay, t.recurrence_clock as recurrenceClock,
      t.parent_task_id as parentTaskId, t.position, d.depth
    from tasks t join d on d.id = t.id
    order by d.depth, t.position, t.created_at, t.id
    limit ${MAX_DUPLICATE_SUBTREE + 1}
  `);
}

export type DuplicateTaskResult = { task: Task; subtasks: number };

/** Copies a task and its whole live subtree directly after the original. */
export function duplicateTask(ctx: Ctx, idOrIdentifier: string): DuplicateTaskResult {
  return tx(ctx, () => {
    const root = requireTaskRow(ctx, idOrIdentifier);
    const nodes = liveSubtreeRows(ctx, root.id);
    if (nodes.length > MAX_DUPLICATE_SUBTREE) {
      throw new ServiceError(
        "invalid",
        `duplicate: this task's subtree has more than ${MAX_DUPLICATE_SUBTREE} live tasks; the limit is ${MAX_DUPLICATE_SUBTREE}`,
      );
    }
    const position = positionAfterRow(
      ctx,
      siblingRows(ctx, root.boardId, root.stageId, root.parentTaskId),
      root.id,
    );
    const newOf = new Map<string, string>();
    let copyRow: typeof A.$inferSelect | null = null;
    const now = ctx.now();
    const nowIso = now.toISOString();
    for (const node of nodes) {
      const newId = randomUUID();
      const isRoot = node.id === root.id;
      const parentTaskId = isRoot ? root.parentTaskId : (newOf.get(node.parentTaskId ?? "") ?? null);
      const reminder = reminderStateFor(ctx, node.dueAt, node.dueAt ? node.remindOffset : null, now);
      ctx.db
        .insert(A)
        .values({
          id: newId,
          number: allocateTaskNumber(ctx, node.boardId),
          title: validateTitle(node.title),
          notes: node.notes,
          boardId: node.boardId,
          stageId: isRoot ? root.stageId : null,
          status: "open",
          priority: node.priority,
          dueAt: node.dueAt,
          dueHasTime: Boolean(node.dueHasTime),
          remindOffset: node.remindOffset,
          remindedAt: reminder.remindedAt,
          reminderSeenAt: reminder.reminderSeenAt,
          recurrence: node.recurrence,
          recurrenceDay: node.recurrenceDay,
          recurrenceClock: node.recurrenceClock,
          parentTaskId,
          position: isRoot ? position : node.position,
          completedAt: null,
          createdBy: ctx.actor,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      newOf.set(node.id, newId);
      const labels = taskLabelIds(ctx, node.id);
      for (const labelId of labels) {
        ctx.db.insert(schema.taskLabels).values({ taskId: newId, labelId }).run();
      }
      copyTaskPropertyValues(ctx, node.id, newId);
      copyTaskMentions(ctx, node.id, newId, ctx.actor, nowIso);
      const row = rowById(ctx, newId);
      if (isRoot) copyRow = row;
      emitChange(ctx, { entity: "task", id: newId, boardId: row.boardId, action: "created" });
      logActivity(ctx, {
        taskId: newId,
        boardId: row.boardId,
        action: "task.created",
        details: { title: row.title },
      });
    }
    if (!copyRow) throw new ServiceError("not_found", "Task not found");
    return { task: taskDto(ctx, copyRow), subtasks: nodes.length - 1 };
  });
}

// ---------------------------------------------------------------------------
// delete / restore
// ---------------------------------------------------------------------------

export function deleteTask(ctx: Ctx, idOrIdentifier: string): boolean {
  return tx(ctx, () => {
    const row = requireTaskRow(ctx, idOrIdentifier);
    const deleted = softDelete(ctx, "task", row.id);
    if (deleted) {
      logActivity(ctx, { taskId: row.id, boardId: row.boardId, action: "task.deleted" });
    }
    return deleted;
  });
}

export function restoreTask(ctx: Ctx, idOrIdentifier: string) {
  return tx(ctx, () => {
    const id = resolveTaskId(ctx, idOrIdentifier, { includeTrashed: true });
    return restoreBatch(ctx, batchIdOf("task", id));
  });
}

// ---------------------------------------------------------------------------
// subtasks / tree / breadcrumb
// ---------------------------------------------------------------------------

/** Direct children in position order, each with its own descendant progress. */
export function listSubtasks(ctx: Ctx, taskId: string): Task[] {
  const id = resolveTaskId(ctx, taskId);
  const rows = ctx.db
    .select()
    .from(A)
    .where(and(eq(A.parentTaskId, id), liveTask))
    .orderBy(asc(A.position), asc(A.createdAt))
    .all();
  return tasksDto(ctx, rows);
}

export type TaskTreeNode = Task & { subtasks: TaskTreeNode[] };

export function taskTree(ctx: Ctx, taskId: string, maxDepth = 20): TaskTreeNode[] {
  const id = resolveTaskId(ctx, taskId);
  const descendants = maxDepth > 0 ? taskDescendantIds(ctx, id) : [];
  const rows = descendants.length
    ? ctx.db
        .select()
        .from(A)
        .where(and(liveTask, inArray(A.id, descendants)))
        .orderBy(asc(A.position), asc(A.createdAt))
        .all()
    : [];
  const childrenOf = new Map<string, (typeof A.$inferSelect)[]>();
  for (const row of rows) {
    if (!row.parentTaskId) continue;
    const list = childrenOf.get(row.parentTaskId);
    if (list) list.push(row);
    else childrenOf.set(row.parentTaskId, [row]);
  }
  const rc = loadReadContext(ctx, rows);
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
export function taskBreadcrumb(ctx: Ctx, idOrIdentifier: string): TaskBreadcrumbItem[] {
  const id = resolveTaskId(ctx, idOrIdentifier);
  const rows = ctx.db.all<{
    id: string;
    title: string | null;
    boardId: string;
    number: number;
    depth: number;
  }>(sql`
    with recursive up(start, id, parent, title, board_id, number, depth) as (
      select t.id, t.id, t.parent_task_id, t.title, t.board_id, t.number, 0
      from tasks t where t.id = ${id}
      union
      select up.start, p.id, p.parent_task_id, p.title, p.board_id, p.number, up.depth + 1
      from tasks p join up on p.id = up.parent
    )
    select id, title, board_id as boardId, number, depth from up where depth > 0 order by depth desc
  `);
  const keys = boardKeysFor(
    ctx,
    rows.map((r) => r.boardId),
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    identifier: taskIdentifierOf(keys.get(r.boardId) ?? "TSK", r.number),
  }));
}
