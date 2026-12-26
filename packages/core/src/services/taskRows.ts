import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { type Ctx, emitChange } from "../ctx";
import { parseTaskIdentifier } from "../identifiers";
import { POSITION_STEP } from "./shared";
import { resolveBoardIdForKey } from "./taskIdentifiers";

type TaskRow = typeof schema.tasks.$inferSelect;
const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

export function getTaskRow(ctx: Ctx, id: string): TaskRow | null {
  return (
    ctx.db
      .select()
      .from(A)
      .where(and(eq(A.id, id), liveTask))
      .get() ?? null
  );
}

export function findTaskRowByIdentifier(
  ctx: Ctx,
  raw: string,
  opts: { includeTrashed?: boolean } = {},
): TaskRow | null {
  const parsed = parseTaskIdentifier(raw);
  if (!parsed) return null;
  const boardId = resolveBoardIdForKey(ctx, parsed.key);
  if (!boardId) return null;
  const row = ctx.db
    .select()
    .from(A)
    .where(and(eq(A.boardId, boardId), eq(A.number, parsed.number)))
    .get();
  if (row) {
    if (row.deletedAt && !opts.includeTrashed) return null;
    return row;
  }
  const old = ctx.db
    .select({ taskId: schema.taskOldIdentifiers.taskId })
    .from(schema.taskOldIdentifiers)
    .where(
      and(
        eq(schema.taskOldIdentifiers.boardId, boardId),
        eq(schema.taskOldIdentifiers.number, parsed.number),
      ),
    )
    .get();
  if (!old) return null;
  return (
    ctx.db
      .select()
      .from(A)
      .where(and(eq(A.id, old.taskId), ...(opts.includeTrashed ? [] : [liveTask])))
      .get() ?? null
  );
}

/**
 * The stored task id a route parameter names: a stored id, or an identifier (`WEB-12`, `web12`).
 * Identifiers are case-insensitive and also resolve through a board's retired keys. Restore is the
 * only caller that passes `includeTrashed`.
 */
export function resolveTaskId(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: { includeTrashed?: boolean } = {},
): string {
  if (opts.includeTrashed) {
    const anyRow = ctx.db.select({ id: A.id }).from(A).where(eq(A.id, idOrIdentifier)).get();
    if (anyRow) return anyRow.id;
    return findTaskRowByIdentifier(ctx, idOrIdentifier, { includeTrashed: true })?.id ?? idOrIdentifier;
  }
  const row = getTaskRow(ctx, idOrIdentifier);
  if (row) return row.id;
  const byIdentifier = findTaskRowByIdentifier(ctx, idOrIdentifier);
  if (byIdentifier) return byIdentifier.id;
  const ci = ctx.db
    .select({ id: A.id })
    .from(A)
    .where(sql`lower(${A.id}) = ${idOrIdentifier.toLowerCase()} and ${A.deletedAt} is null`)
    .get();
  return ci?.id ?? idOrIdentifier;
}

export function requireTaskRow(ctx: Ctx, idOrIdentifier: string): TaskRow {
  const id = resolveTaskId(ctx, idOrIdentifier);
  const row = getTaskRow(ctx, id);
  if (!row) throw new ServiceError("not_found", "Task not found");
  return row;
}

/** Every descendant id of `taskId` (not itself), in stable order. */
export function taskDescendantIds(ctx: Ctx, taskId: string): string[] {
  return ctx.db
    .all<{ id: string }>(sql`
      with recursive d(id) as (
        select id from tasks where parent_task_id = ${taskId}
        union
        select t.id from tasks t join d on t.parent_task_id = d.id
      ) select id from d order by id
    `)
    .map((r) => r.id);
}

/** True when `candidate` is `root` itself or below it; a parent move must not create a cycle. */
export function inSubtree(ctx: Ctx, root: string, candidate: string): boolean {
  return (
    (ctx.db.get<{ n: number }>(sql`
      with recursive d(id) as (
        select ${root}
        union
        select t.id from tasks t join d on t.parent_task_id = d.id
      ) select count(*) as n from d where id = ${candidate}
    `)?.n ?? 0) > 0
  );
}

export function endPosition(ctx: Ctx, where: SQL | undefined): number {
  const row = ctx.db
    .select({ position: sql<number>`coalesce(max(${A.position}), 0)` })
    .from(A)
    .where(and(liveTask, ...(where ? [where] : [])))
    .get();
  return (row?.position ?? 0) + POSITION_STEP;
}

/** Live cards of one target list in display order, including completed cards. */
export function siblingRows(
  ctx: Ctx,
  boardId: string,
  stageId: string | null,
  parentTaskId: string | null,
): TaskRow[] {
  const where = parentTaskId
    ? eq(A.parentTaskId, parentTaskId)
    : and(
        eq(A.boardId, boardId),
        stageId ? eq(A.stageId, stageId) : isNull(A.stageId),
        isNull(A.parentTaskId),
      );
  return ctx.db
    .select()
    .from(A)
    .where(and(liveTask, where))
    .orderBy(asc(A.position), asc(A.createdAt), asc(A.id))
    .all();
}

/**
 * The position for `id` in `rows` directly before/after a neighbour, or at the end when neither is
 * named. Renumbers the list only when no whole number is left between the two cards.
 */
export function relativePosition(
  ctx: Ctx,
  rows: TaskRow[],
  id: string,
  beforeId?: string | null,
  afterId?: string | null,
): number {
  if (beforeId && afterId) {
    throw new ServiceError("invalid", "beforeId/afterId: pass one neighbour, not both");
  }
  const neighbourId = beforeId ?? afterId ?? null;
  if (neighbourId === id) {
    throw new ServiceError("invalid", "beforeId/afterId: a task cannot be its own neighbour");
  }
  const others = rows.filter((row) => row.id !== id);
  if (!neighbourId) {
    const last = others.at(-1);
    return last ? last.position + POSITION_STEP : POSITION_STEP;
  }
  const at = others.findIndex((row) => row.id === neighbourId);
  if (at < 0) {
    throw new ServiceError(
      "invalid",
      `${beforeId ? "beforeId" : "afterId"}: that task is not in the target list`,
    );
  }
  const index = beforeId ? at : at + 1;
  const prev = others[index - 1];
  const next = others[index];
  if (!prev && !next) return POSITION_STEP;
  if (!prev && next) return next.position - POSITION_STEP;
  if (prev && !next) return prev.position + POSITION_STEP;
  if (!prev || !next) return POSITION_STEP;
  if (next.position - prev.position > 1) {
    return prev.position + Math.floor((next.position - prev.position) / 2);
  }
  const nowIso = ctx.now().toISOString();
  const ordered: Array<{ id: string; position?: number; boardId?: string }> = [...others];
  ordered.splice(index, 0, { id });
  ordered.forEach((row, i) => {
    if (row.id === id) return;
    const position = (i + 1) * POSITION_STEP * 2;
    if (row.position === position) return;
    ctx.db.update(A).set({ position, updatedAt: nowIso }).where(eq(A.id, row.id)).run();
    emitChange(ctx, {
      entity: "task",
      id: row.id,
      boardId: row.boardId ?? rows.find((r) => r.id === row.id)?.boardId ?? null,
      action: "reordered",
    });
  });
  return (index + 1) * POSITION_STEP * 2 - POSITION_STEP;
}

/** Where a copy should sit to land directly after `afterId`, renumbering only when needed. */
export function positionAfterRow(ctx: Ctx, rows: TaskRow[], afterId: string): number {
  const at = rows.findIndex((row) => row.id === afterId);
  const current = rows[at];
  if (at < 0 || !current) throw new ServiceError("invalid", "duplicate: the task is not in its column");
  const next = rows[at + 1];
  if (!next) return current.position + POSITION_STEP;
  if (next.position - current.position > 1) {
    return current.position + Math.floor((next.position - current.position) / 2);
  }
  const nowIso = ctx.now().toISOString();
  rows.forEach((row, i) => {
    const position = (i + 1) * POSITION_STEP * 2;
    if (row.position === position) return;
    ctx.db.update(A).set({ position, updatedAt: nowIso }).where(eq(A.id, row.id)).run();
    emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reordered" });
  });
  return (at + 1) * POSITION_STEP * 2 + POSITION_STEP;
}

function isCopiedCreation(details: Record<string, unknown> | null): boolean {
  return typeof details?.from === "string";
}

/**
 * True when anything changed the occurrence or its subtree after the spawn created it: an edit or
 * comment on a descendant, a task added or moved in, an outside dependency pointing into the
 * subtree, or a board change (including one inherited from a moved parent). The copied subtasks'
 * own creation and dependencies inside the subtree are part of the spawn, not edits.
 */
export function occurrenceEditedSinceSpawn(ctx: Ctx, id: string): boolean {
  const subtree = [id, ...taskDescendantIds(ctx, id)];
  const subtreeSet = new Set(subtree);
  const createdOn = new Map<string, string | null>();
  const activity = ctx.db
    .select({
      taskId: schema.taskActivity.taskId,
      action: schema.taskActivity.action,
      boardId: schema.taskActivity.boardId,
      details: schema.taskActivity.details,
    })
    .from(schema.taskActivity)
    .where(inArray(schema.taskActivity.taskId, subtree))
    .all();
  for (const row of activity) {
    if (!row.taskId) continue;
    const isSpawn =
      (row.taskId === id && row.action === "task.spawned") ||
      (row.action === "task.created" && isCopiedCreation(row.details));
    if (!isSpawn) return true;
    if (!createdOn.has(row.taskId)) createdOn.set(row.taskId, row.boardId);
  }
  const rows = ctx.db.select({ id: A.id, boardId: A.boardId }).from(A).where(inArray(A.id, subtree)).all();
  for (const row of rows) {
    if (createdOn.has(row.id) && createdOn.get(row.id) !== row.boardId) return true;
  }
  const incoming = ctx.db
    .select({
      taskId: schema.taskDependencies.taskId,
      dependsOnId: schema.taskDependencies.dependsOnId,
    })
    .from(schema.taskDependencies)
    .where(inArray(schema.taskDependencies.dependsOnId, subtree))
    .all();
  for (const edge of incoming) {
    if (!subtreeSet.has(edge.taskId)) return true;
  }
  return false;
}

/** Whether `number` has never been handed out on a board (trashed tasks still count). */
export function taskNumberFree(ctx: Ctx, boardId: string, number: number): boolean {
  return !ctx.db
    .select({ id: A.id })
    .from(A)
    .where(and(eq(A.boardId, boardId), eq(A.number, number)))
    .get();
}
