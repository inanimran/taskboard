import { and, asc, inArray, isNotNull, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import * as schema from "../schema";
import { getAgentSeenCursor } from "../settings";
import { chunks, isDict } from "./util";

const A = schema.taskActivity;

export type AgentActivityRow = {
  id: string;
  taskId: string;
  boardId: string | null;
  action: string;
  actor: string | null;
  details: Record<string, unknown> | null;
  at: string;
  rowId: number;
};

const IGNORED_ACTIONS = new Set([
  "task.reordered",
  "task.reminded",
  "task.bulk_updated",
  "task.batch_undone",
  "task.mentioned",
]);

/** Fields that only carry bookkeeping or card order; a change touching only these is a reorder. */
const NON_VISIBLE_FIELDS = new Set([
  "position",
  "number",
  "dueHasTime",
  "recurrenceDay",
  "recurrenceClock",
  "remindedAt",
  "reminderSeenAt",
  "updatedAt",
  "completedAt",
  "nextTaskId",
]);

/** True when an agent activity row represents a visible change (not an old ignored action or pure reorder). */
export function isEffectiveAgentActivity(
  action: string,
  details: Record<string, unknown> | null | undefined,
): boolean {
  if (IGNORED_ACTIONS.has(action)) return false;
  if (action === "task.updated" || action === "task.moved") {
    const changes = details?.changes;
    if (!isDict(changes)) return true;
    return Object.keys(changes).some((key) => !NON_VISIBLE_FIELDS.has(key));
  }
  if (action === "task.properties_set") {
    const properties = details?.properties;
    return isDict(properties) && Object.keys(properties).length > 0;
  }
  if (action === "task.labels_set") {
    return JSON.stringify(details?.from ?? []) !== JSON.stringify(details?.to ?? []);
  }
  if (action === "task.depends_on_set") {
    return JSON.stringify(details?.from ?? []) !== JSON.stringify(details?.to ?? []);
  }
  return true;
}

export function agentDisplayName(actor: string | null | undefined): string | null {
  if (!actor) return null;
  return actor.startsWith("token:") ? actor.slice("token:".length) : actor;
}

export type SeenMarker = { at: string; rowId: number | null };

/** Resolves the stored seen marker, including the event row order when an event id is stored. */
export function resolveAgentSeenMarker(ctx: Ctx): SeenMarker | null {
  const cursor = getAgentSeenCursor(ctx.db);
  if (!cursor) return null;
  let rowId = cursor.rowId;
  if (rowId === null && cursor.eventId) {
    const row = ctx.db.get<{ at: string; rowId: number }>(
      sql`select at, rowid as rowId from task_activity where id = ${cursor.eventId}`,
    );
    if (row && row.at === cursor.at) rowId = Number(row.rowId);
  }
  return { at: cursor.at, rowId };
}

function unseenWhere(marker: SeenMarker) {
  const agent = sql`substr(${A.actor}, 1, 6) = 'token:'`;
  if (marker.rowId !== null) {
    return and(
      agent,
      isNotNull(A.taskId),
      sql`(${A.at} > ${marker.at} or (${A.at} = ${marker.at} and task_activity.rowid > ${marker.rowId}))`,
    );
  }
  return and(agent, isNotNull(A.taskId), sql`${A.at} > ${marker.at}`);
}

/** Unseen agent activity rows (all visible changes), oldest first. */
export function listUnseenAgentActivity(ctx: Ctx): AgentActivityRow[] {
  const marker = resolveAgentSeenMarker(ctx);
  if (!marker) return [];
  const rows = ctx.db
    .select({
      id: A.id,
      taskId: A.taskId,
      boardId: A.boardId,
      action: A.action,
      actor: A.actor,
      details: A.details,
      at: A.at,
      rowId: sql<number>`task_activity.rowid`,
    })
    .from(A)
    .where(unseenWhere(marker))
    .orderBy(asc(A.at), sql`task_activity.rowid asc`)
    .all();
  return rows
    .filter((row) => row.taskId !== null && isEffectiveAgentActivity(row.action, row.details))
    .map((row) => ({
      ...row,
      taskId: row.taskId as string,
      rowId: Number(row.rowId),
      details: row.details ?? null,
    }));
}

/**
 * For each task id, the chain from itself up through its parents to its top-level task
 * (`[self, parent, ..., root]`). Missing (purged) rows end the chain.
 */
export function taskLineage(ctx: Ctx, ids: string[]): Map<string, string[]> {
  const unique = [...new Set(ids)];
  const parentOf = new Map<string, string | null>();
  const loaded = new Set<string>();
  let pending = unique.filter((id) => !loaded.has(id));
  while (pending.length) {
    const next: string[] = [];
    for (const chunk of chunks(pending)) {
      const rows = ctx.db
        .select({ id: schema.tasks.id, parentTaskId: schema.tasks.parentTaskId })
        .from(schema.tasks)
        .where(inArray(schema.tasks.id, chunk))
        .all();
      const seen = new Set<string>();
      for (const row of rows) {
        seen.add(row.id);
        loaded.add(row.id);
        parentOf.set(row.id, row.parentTaskId);
        if (row.parentTaskId && !loaded.has(row.parentTaskId)) next.push(row.parentTaskId);
      }
      for (const id of chunk) {
        if (!seen.has(id)) {
          loaded.add(id);
          parentOf.set(id, null);
        }
      }
    }
    pending = [...new Set(next)].filter((id) => !loaded.has(id));
  }
  const out = new Map<string, string[]>();
  for (const id of unique) {
    const chain = [id];
    const seen = new Set([id]);
    let current = id;
    while (true) {
      const parent = parentOf.get(current);
      if (!parent || seen.has(parent)) break;
      chain.push(parent);
      seen.add(parent);
      current = parent;
    }
    out.set(id, chain);
  }
  return out;
}

const ignoredActionsSql = () =>
  sql.join(
    [...IGNORED_ACTIONS].map((action) => sql`${action}`),
    sql`, `,
  );
const nonVisibleFieldsSql = () =>
  sql.join(
    [...NON_VISIBLE_FIELDS].map((field) => sql`${field}`),
    sql`, `,
  );

/** Same visible-change rule as `isEffectiveAgentActivity`, evaluated in SQL over `details`. */
function effectiveAgentActivitySql() {
  const ignored = ignoredActionsSql();
  const nonVisible = nonVisibleFieldsSql();
  return sql`(
    ${A.action} not in (${ignored})
    and case
      when ${A.action} in ('task.updated', 'task.moved') then
        case
          when exists (
            select 1 from json_each(${A.details}, '$.changes') where key not in (${nonVisible})
          ) then 1
          when json_type(${A.details}, '$.changes') is not 'object' then 1
          else 0
        end
      when ${A.action} = 'task.properties_set' then
        case
          when exists (select 1 from json_each(${A.details}, '$.properties')) then 1
          when json_type(${A.details}, '$.properties') is not 'object' then 1
          else 0
        end
      when ${A.action} = 'task.labels_set' then
        case
          when coalesce(json_extract(${A.details}, '$.from'), '[]')
            <> coalesce(json_extract(${A.details}, '$.to'), '[]') then 1
          else 0
        end
      when ${A.action} = 'task.depends_on_set' then
        case
          when coalesce(json_extract(${A.details}, '$.from'), '[]')
            <> coalesce(json_extract(${A.details}, '$.to'), '[]') then 1
          else 0
        end
      else 1
    end
  )`;
}

/**
 * Roots whose unseen agent events are only comments that are still open questions. Those belong to
 * "Needs you", not to the list of changes.
 */
export function openQuestionOnlyRoots(ctx: Ctx, rows: AgentActivityRow[]): Set<string> {
  if (!rows.length) return new Set();
  const lineage = taskLineage(
    ctx,
    rows.map((row) => row.taskId),
  );
  const rootOf = (taskId: string): string => {
    const chain = lineage.get(taskId) ?? [taskId];
    return chain.at(-1) ?? taskId;
  };
  const commentIds = new Set<string>();
  for (const row of rows) {
    if (row.action !== "task_comment.created" && row.action !== "task_comment.updated") continue;
    if (isDict(row.details) && typeof row.details.commentId === "string") {
      commentIds.add(row.details.commentId);
    }
  }
  const open = new Set<string>();
  for (const chunk of chunks([...commentIds])) {
    for (const comment of ctx.db
      .select({
        id: schema.taskComments.id,
        needsAnswer: schema.taskComments.needsAnswer,
        answeredAt: schema.taskComments.answeredAt,
        dismissedAt: schema.taskComments.dismissedAt,
        deletedAt: schema.taskComments.deletedAt,
      })
      .from(schema.taskComments)
      .where(inArray(schema.taskComments.id, chunk))
      .all()) {
      if (comment.needsAnswer && !comment.answeredAt && !comment.dismissedAt && !comment.deletedAt) {
        open.add(comment.id);
      }
    }
  }
  const onlyQuestionByRoot = new Map<string, boolean>();
  for (const row of rows) {
    const root = rootOf(row.taskId);
    const isOpenQuestion =
      (row.action === "task_comment.created" || row.action === "task_comment.updated") &&
      isDict(row.details) &&
      typeof row.details.commentId === "string" &&
      open.has(row.details.commentId);
    onlyQuestionByRoot.set(root, (onlyQuestionByRoot.get(root) ?? true) && isOpenQuestion);
  }
  const out = new Set<string>();
  for (const [root, only] of onlyQuestionByRoot) if (only) out.add(root);
  return out;
}

/** Task ids (and their ancestors) with unseen visible agent changes; decided in SQL, no payloads loaded. */
export function loadAgentChangedTaskIds(ctx: Ctx): Set<string> {
  const marker = resolveAgentSeenMarker(ctx);
  if (!marker) return new Set();
  const rows = ctx.db
    .selectDistinct({ taskId: A.taskId })
    .from(A)
    .where(and(unseenWhere(marker), isNotNull(A.taskId), effectiveAgentActivitySql()))
    .all();
  if (!rows.length) return new Set();
  const changed = new Set(rows.map((row) => row.taskId as string));
  const lineage = taskLineage(ctx, [...changed]);
  const out = new Set<string>();
  for (const id of changed) {
    for (const ancestor of lineage.get(id) ?? [id]) out.add(ancestor);
  }
  return out;
}
