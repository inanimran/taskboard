import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, gte, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { type Ctx, emitChange } from "../ctx";
import { parseTaskIdentifier } from "../identifiers";
import { lockFound } from "./locks";
import { POSITION_STEP } from "./shared";
import { resolveBoardIdForKey } from "./taskIdentifiers";
import { chunks } from "./util";

type TaskRow = typeof schema.tasks.$inferSelect;
const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

export async function getTaskRow(ctx: Ctx, id: string): Promise<TaskRow | null> {
  const [row] = await ctx.ws
    .select()
    .from(A)
    .where(and(eq(A.id, id), liveTask))
    .limit(1);
  return row ?? null;
}

export async function findTaskRowByIdentifier(
  ctx: Ctx,
  raw: string,
  opts: { includeTrashed?: boolean } = {},
): Promise<TaskRow | null> {
  const parsed = parseTaskIdentifier(raw);
  if (!parsed) return null;
  const boardId = await resolveBoardIdForKey(ctx, parsed.key);
  if (!boardId) return null;
  const [row] = await ctx.ws
    .select()
    .from(A)
    .where(and(eq(A.boardId, boardId), eq(A.number, parsed.number)))
    .limit(1);
  if (row) {
    if (row.deletedAt && !opts.includeTrashed) return null;
    return row;
  }
  const [old] = await ctx.ws
    .select({ taskId: schema.taskOldIdentifiers.taskId })
    .from(schema.taskOldIdentifiers)
    .where(
      and(
        eq(schema.taskOldIdentifiers.boardId, boardId),
        eq(schema.taskOldIdentifiers.number, parsed.number),
      ),
    )
    .limit(1);
  if (!old) return null;
  const [found] = await ctx.ws
    .select()
    .from(A)
    .where(and(eq(A.id, old.taskId), ...(opts.includeTrashed ? [] : [liveTask])))
    .limit(1);
  return found ?? null;
}

/**
 * The stored task id a route parameter names: a stored id, or an identifier (`WEB-12`, `web12`).
 * Identifiers are case-insensitive and also resolve through a board's retired keys. Restore is the
 * only caller that passes `includeTrashed`.
 */
export async function resolveTaskId(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: { includeTrashed?: boolean } = {},
): Promise<string> {
  if (opts.includeTrashed) {
    const [anyRow] = await ctx.ws.select({ id: A.id }).from(A).where(eq(A.id, idOrIdentifier)).limit(1);
    if (anyRow) return anyRow.id;
    return (
      (await findTaskRowByIdentifier(ctx, idOrIdentifier, { includeTrashed: true }))?.id ?? idOrIdentifier
    );
  }
  const row = await getTaskRow(ctx, idOrIdentifier);
  if (row) return row.id;
  const byIdentifier = await findTaskRowByIdentifier(ctx, idOrIdentifier);
  if (byIdentifier) return byIdentifier.id;
  // Stored ids are lower case, so the primary key finds one that was written in capitals.
  const lower = idOrIdentifier.toLowerCase();
  if (lower === idOrIdentifier) return idOrIdentifier;
  return (await getTaskRow(ctx, lower))?.id ?? idOrIdentifier;
}

export async function requireTaskRow(ctx: Ctx, idOrIdentifier: string): Promise<TaskRow> {
  const id = await resolveTaskId(ctx, idOrIdentifier);
  const row = await getTaskRow(ctx, id);
  if (!row) throw new ServiceError("not_found", "Task not found");
  return row;
}

/** Every descendant id of a task or of several (not themselves), in stable order. */
export async function taskDescendantIds(ctx: Ctx, taskId: string | string[]): Promise<string[]> {
  const result = await ctx.ws.execute<{ id: string }>(
    (workspaceId) => sql`
    with recursive d(id) as (
      select id from tasks
      where workspace_id = ${workspaceId} and parent_task_id = any(${sql.param([taskId].flat())}::text[])
      union
      select t.id from tasks t join d on t.parent_task_id = d.id
      where t.workspace_id = ${workspaceId}
    ) select id from d order by id collate "C"
  `,
  );
  return result.rows.map((r) => r.id);
}

/** Whether completing these tasks with everything below them can create a next occurrence. */
export async function subtreeRepeats(ctx: Ctx, ids: string[]): Promise<boolean> {
  const result = await ctx.ws.execute(
    (workspaceId) => sql`
    with recursive d(id) as (
      select id from tasks where workspace_id = ${workspaceId} and id = any(${sql.param(ids)}::text[])
      union
      select t.id from tasks t join d on t.parent_task_id = d.id
      where t.workspace_id = ${workspaceId}
    ) select 1 from tasks t join d on d.id = t.id
    where t.workspace_id = ${workspaceId} and t.recurrence is not null limit 1
  `,
  );
  return result.rows.length > 0;
}

/** True when `candidate` is `root` itself or below it; a parent move must not create a cycle. */
export async function inSubtree(ctx: Ctx, root: string, candidate: string): Promise<boolean> {
  const result = await ctx.ws.execute<{ n: number }>(
    (workspaceId) => sql`
    with recursive d(id) as (
      select ${root}::text
      union
      select t.id from tasks t join d on t.parent_task_id = d.id
      where t.workspace_id = ${workspaceId}
    ) select count(*) as n from d where id = ${candidate}
  `,
  );
  return Number(result.rows[0]?.n ?? 0) > 0;
}

export async function endPosition(ctx: Ctx, where: SQL | undefined): Promise<number> {
  const [row] = await ctx.ws
    .select({ position: sql<number>`coalesce(max(${A.position}), 0)` })
    .from(A)
    .where(and(liveTask, ...(where ? [where] : [])))
    .limit(1);
  return Number(row?.position ?? 0) + POSITION_STEP;
}

/** The cards of one stage, or the subtasks of one task. */
export type TaskList = Pick<TaskRow, "boardId" | "stageId" | "parentTaskId">;

/** Live cards of one target list in display order, including completed cards. */
export async function siblingRows(
  ctx: Ctx,
  { boardId, stageId, parentTaskId }: TaskList,
): Promise<TaskRow[]> {
  const where = parentTaskId
    ? eq(A.parentTaskId, parentTaskId)
    : and(
        eq(A.boardId, boardId),
        stageId ? eq(A.stageId, stageId) : isNull(A.stageId),
        isNull(A.parentTaskId),
      );
  return await ctx.ws
    .select()
    .from(A)
    .where(and(liveTask, where))
    .orderBy(asc(A.position), asc(A.createdAt), sql`${A.id} collate "C" asc`);
}

/** `siblingRows` with every row locked, for writing new positions to all of them. */
export async function lockSiblingRows(ctx: Ctx, list: TaskList): Promise<TaskRow[]> {
  let rows: TaskRow[] = [];
  await lockFound(ctx, async () => {
    rows = await siblingRows(ctx, list);
    return rows.map((row) => row.id);
  });
  return rows;
}

/** Writes several position changes in chunked UPDATE ... FROM (VALUES ...) statements. */
export async function updateTaskPositions(
  ctx: Ctx,
  updates: Array<{ id: string; position: number }>,
  nowIso: string,
): Promise<void> {
  for (const chunk of chunks(updates, 5000)) {
    if (!chunk.length) continue;
    const values = sql.join(
      chunk.map((item) => sql`(${item.id}::text, ${item.position}::integer)`),
      sql`, `,
    );
    await ctx.ws.execute(
      (workspaceId) => sql`
      update tasks as t
      set position = v.position, updated_at = ${nowIso}::timestamptz
      from (values ${values}) as v(id, position)
      where t.workspace_id = ${workspaceId} and t.id = v.id
    `,
    );
  }
}

/** Gives the changed rows of one list their new positions and announces them. */
async function renumber(ctx: Ctx, rows: TaskRow[], positionAt: (index: number) => number): Promise<void> {
  const changed = rows
    .map((row, i) => ({ id: row.id, boardId: row.boardId, position: positionAt(i), before: row.position }))
    .filter((row) => row.position !== row.before);
  await updateTaskPositions(ctx, changed, ctx.now().toISOString());
  for (const row of changed) {
    emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reordered" });
  }
}

/**
 * The position for `id` in `list` directly before/after a neighbour. Renumbers the list only when
 * no whole number is left between the two cards; two people may also have picked the same one.
 */
export async function relativePosition(
  ctx: Ctx,
  list: TaskList,
  id: string,
  beforeId?: string | null,
  afterId?: string | null,
): Promise<number> {
  if (beforeId && afterId) {
    throw new ServiceError("invalid", "beforeId/afterId: pass one neighbour, not both");
  }
  const neighbourId = beforeId ?? afterId ?? null;
  if (neighbourId === id) {
    throw new ServiceError("invalid", "beforeId/afterId: a task cannot be its own neighbour");
  }
  const place = (rows: TaskRow[]): { others: TaskRow[]; index: number; position: number | null } => {
    const others = rows.filter((row) => row.id !== id);
    const at = neighbourId ? others.findIndex((row) => row.id === neighbourId) : others.length - 1;
    if (neighbourId && at < 0) {
      throw new ServiceError(
        "invalid",
        `${beforeId ? "beforeId" : "afterId"}: that task is not in the target list`,
      );
    }
    const index = beforeId ? at : at + 1;
    const prev = others[index - 1];
    const next = others[index];
    let position: number | null = null;
    if (!prev) position = next ? next.position - POSITION_STEP : POSITION_STEP;
    else if (!next) position = prev.position + POSITION_STEP;
    else if (next.position - prev.position > 1) {
      position = prev.position + Math.floor((next.position - prev.position) / 2);
    }
    return { others, index, position };
  };
  let found = place(await siblingRows(ctx, list));
  if (found.position === null) found = place(await lockSiblingRows(ctx, list));
  if (found.position !== null) return found.position;
  const { others, index } = found;
  await renumber(ctx, others, (i) => (i < index ? i + 1 : i + 2) * POSITION_STEP * 2);
  return (index + 1) * POSITION_STEP * 2 - POSITION_STEP;
}

/** Where a copy should sit to land directly after `afterId`, renumbering only when needed. */
export async function positionAfterRow(ctx: Ctx, list: TaskList, afterId: string): Promise<number> {
  const place = (rows: TaskRow[]): { rows: TaskRow[]; at: number; position: number | null } => {
    const at = rows.findIndex((row) => row.id === afterId);
    const current = rows[at];
    if (at < 0 || !current) throw new ServiceError("invalid", "duplicate: the task is not in its column");
    const next = rows[at + 1];
    let position: number | null = null;
    if (!next) position = current.position + POSITION_STEP;
    else if (next.position - current.position > 1) {
      position = current.position + Math.floor((next.position - current.position) / 2);
    }
    return { rows, at, position };
  };
  let found = place(await siblingRows(ctx, list));
  if (found.position === null) found = place(await lockSiblingRows(ctx, list));
  if (found.position !== null) return found.position;
  await renumber(ctx, found.rows, (i) => (i + 1) * POSITION_STEP * 2);
  return (found.at + 1) * POSITION_STEP * 2 + POSITION_STEP;
}

function isCopiedCreation(details: Record<string, unknown> | null): boolean {
  return typeof details?.from === "string";
}

/**
 * True when anything changed the occurrence or its subtree after the spawn created it: an edit or
 * comment on a descendant, a task added or moved in, an outside dependency pointing into the
 * subtree, or a board change (including one inherited from a moved parent). A task that was moved in or
 * waited for it and no longer does counts as well, since its history names the occurrence, and so does a
 * copied subtask that has left, wherever it is now and even when it is gone for good. The copied
 * subtasks' own creation and dependencies inside the subtree are part of the spawn, not edits. An
 * occurrence from before its copies were counted cannot be told, so it counts as edited.
 */
export async function occurrenceEditedSinceSpawn(ctx: Ctx, id: string): Promise<boolean> {
  const subtree = [id, ...(await taskDescendantIds(ctx, id))];
  const subtreeSet = new Set(subtree);
  const createdOn = new Map<string, string | null>();
  const activity = await ctx.ws
    .select({
      taskId: schema.taskActivity.taskId,
      action: schema.taskActivity.action,
      boardId: schema.taskActivity.boardId,
      details: schema.taskActivity.details,
      at: schema.taskActivity.at,
    })
    .from(schema.taskActivity)
    .where(inArray(schema.taskActivity.taskId, subtree));
  let spawn: { at: string; copies: unknown } | null = null;
  for (const row of activity) {
    if (!row.taskId) continue;
    const isSpawn =
      (row.taskId === id && row.action === "task.spawned") ||
      (row.action === "task.created" && isCopiedCreation(row.details));
    if (!isSpawn) return true;
    if (row.taskId === id) spawn = { at: row.at, copies: row.details?.copies };
    if (!createdOn.has(row.taskId)) createdOn.set(row.taskId, row.boardId);
  }
  // Everything found so far came with the spawn: the occurrence itself, and the copies still below it.
  if (!spawn || spawn.copies !== createdOn.size - 1) return true;
  const rows = await ctx.ws.select({ id: A.id, boardId: A.boardId }).from(A).where(inArray(A.id, subtree));
  for (const row of rows) {
    if (createdOn.has(row.id) && createdOn.get(row.id) !== row.boardId) return true;
  }
  const incoming = await ctx.ws
    .select({
      taskId: schema.taskDependencies.taskId,
      dependsOnId: schema.taskDependencies.dependsOnId,
    })
    .from(schema.taskDependencies)
    .where(inArray(schema.taskDependencies.dependsOnId, subtree));
  for (const edge of incoming) {
    if (!subtreeSet.has(edge.taskId)) return true;
  }
  const boardId = createdOn.get(id);
  return Boolean(boardId && (await isNamedInHistory(ctx, subtree, boardId, spawn.at)));
}

/**
 * Whether the history of a task names one of `ids` as its parent or as something it waits for. Both
 * need the two on one board, so only what happened there since `since` is read, by index.
 */
async function isNamedInHistory(ctx: Ctx, ids: string[], boardId: string, since: string): Promise<boolean> {
  const H = schema.taskActivity;
  const [found] = await ctx.ws
    .select({ id: H.id })
    .from(H)
    .where(
      and(
        eq(H.boardId, boardId),
        gte(H.at, since),
        inArray(H.action, ["task.moved", "task.depends_on_set"]),
        sql`${H.details}::text like any(${sql.param(ids.map((id) => `%"${id}"%`))}::text[])`,
      ),
    )
    .limit(1);
  return found !== undefined;
}

/** Whether `number` has never been handed out on a board (trashed tasks still count). */
export async function taskNumberFree(ctx: Ctx, boardId: string, number: number): Promise<boolean> {
  const [row] = await ctx.ws
    .select({ id: A.id })
    .from(A)
    .where(and(eq(A.boardId, boardId), eq(A.number, number)))
    .limit(1);
  return !row;
}
