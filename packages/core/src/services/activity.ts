import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import { resolveBoardId } from "./boards";
import { resolveTaskId } from "./taskRows";
import { isDict } from "./util";

export type TaskActivityEntry = typeof schema.taskActivity.$inferSelect;

export type ActivityInput = {
  taskId?: string | null;
  boardId?: string | null;
  action: string;
  actor?: string | null;
  details?: Record<string, unknown> | null;
  batchId?: string | null;
};

type Dict = Record<string, unknown>;

type ActivityTaskRef = { id: string; identifier: string; title: string | null };
type ActivityLabelRef = { id: string; name: string };

function stageNameOf(ctx: Ctx, raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return String(raw);
  const row = ctx.db
    .select({ name: schema.boardStages.name })
    .from(schema.boardStages)
    .where(eq(schema.boardStages.id, raw))
    .get();
  return row?.name ?? raw;
}

function labelRefOf(ctx: Ctx, id: string): ActivityLabelRef {
  const row = ctx.db
    .select({ name: schema.labels.name })
    .from(schema.labels)
    .where(eq(schema.labels.id, id))
    .get();
  return { id, name: row?.name ?? id };
}

function labelRefsOf(ctx: Ctx, raw: unknown): ActivityLabelRef[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is string => typeof id === "string").map((id) => labelRefOf(ctx, id));
}

function boardRefOf(ctx: Ctx, raw: unknown): { id: string; name: string } | null {
  if (typeof raw !== "string" || !raw) return null;
  const row = ctx.db
    .select({ name: schema.boards.name })
    .from(schema.boards)
    .where(eq(schema.boards.id, raw))
    .get();
  return { id: raw, name: row?.name ?? raw };
}

function taskRefOf(ctx: Ctx, raw: unknown): ActivityTaskRef | null {
  if (typeof raw !== "string" || !raw) return null;
  const row = ctx.db
    .select({
      id: schema.tasks.id,
      title: schema.tasks.title,
      number: schema.tasks.number,
      boardId: schema.tasks.boardId,
    })
    .from(schema.tasks)
    .where(eq(schema.tasks.id, raw))
    .get();
  if (!row) return { id: raw, identifier: raw, title: null };
  const board = ctx.db
    .select({ key: schema.boards.key })
    .from(schema.boards)
    .where(eq(schema.boards.id, row.boardId))
    .get();
  return {
    id: row.id,
    identifier: taskIdentifierOf(board?.key ?? "TSK", row.number),
    title: row.title,
  };
}

function enrichChanges(ctx: Ctx, changes: Dict): Dict {
  const next: Dict = { ...changes };
  const stage = changes.stageId;
  if (isDict(stage) && (!Object.hasOwn(stage, "fromName") || !Object.hasOwn(stage, "toName"))) {
    next.stageId = {
      ...stage,
      fromName: Object.hasOwn(stage, "fromName") ? stage.fromName : stageNameOf(ctx, stage.from),
      toName: Object.hasOwn(stage, "toName") ? stage.toName : stageNameOf(ctx, stage.to),
    };
  }
  const board = changes.boardId;
  if (isDict(board) && (!Object.hasOwn(board, "fromBoard") || !Object.hasOwn(board, "toBoard"))) {
    next.boardId = {
      ...board,
      fromBoard: Object.hasOwn(board, "fromBoard") ? board.fromBoard : boardRefOf(ctx, board.from),
      toBoard: Object.hasOwn(board, "toBoard") ? board.toBoard : boardRefOf(ctx, board.to),
    };
  }
  const parent = changes.parentTaskId;
  if (isDict(parent) && (!Object.hasOwn(parent, "fromTask") || !Object.hasOwn(parent, "toTask"))) {
    next.parentTaskId = {
      ...parent,
      fromTask: Object.hasOwn(parent, "fromTask") ? parent.fromTask : taskRefOf(ctx, parent.from),
      toTask: Object.hasOwn(parent, "toTask") ? parent.toTask : taskRefOf(ctx, parent.to),
    };
  }
  const labels = changes.labels;
  if (isDict(labels) && (!Object.hasOwn(labels, "fromLabels") || !Object.hasOwn(labels, "toLabels"))) {
    next.labels = {
      ...labels,
      fromLabels: Object.hasOwn(labels, "fromLabels") ? labels.fromLabels : labelRefsOf(ctx, labels.from),
      toLabels: Object.hasOwn(labels, "toLabels") ? labels.toLabels : labelRefsOf(ctx, labels.to),
    };
  }
  return next;
}

/**
 * Adds resolved names/identifiers for the ids an activity entry refers to. New entries store the
 * snapshot in `details`, so later renames and deletes keep the names as they were at the change.
 */
export function enrichActivityDetails(
  ctx: Ctx,
  action: string,
  details: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!details) return null;
  const out: Record<string, unknown> = { ...details };
  if (isDict(details.changes)) out.changes = enrichChanges(ctx, details.changes);
  if (
    action === "task.labels_set" &&
    (!Object.hasOwn(out, "fromLabels") || !Object.hasOwn(out, "toLabels"))
  ) {
    out.fromLabels = Object.hasOwn(out, "fromLabels") ? out.fromLabels : labelRefsOf(ctx, out.from);
    out.toLabels = Object.hasOwn(out, "toLabels") ? out.toLabels : labelRefsOf(ctx, out.to);
  }
  if (
    action === "task.depends_on_set" &&
    (!Object.hasOwn(out, "fromTasks") || !Object.hasOwn(out, "toTasks"))
  ) {
    const refs = (raw: unknown): ActivityTaskRef[] =>
      Array.isArray(raw)
        ? raw
            .filter((id): id is string => typeof id === "string")
            .map((id) => taskRefOf(ctx, id))
            .filter((ref): ref is ActivityTaskRef => ref !== null)
        : [];
    out.fromTasks = Object.hasOwn(out, "fromTasks") ? out.fromTasks : refs(out.from);
    out.toTasks = Object.hasOwn(out, "toTasks") ? out.toTasks : refs(out.to);
  }
  if (Array.isArray(details.droppedLabelIds) && !Object.hasOwn(out, "droppedLabels")) {
    out.droppedLabels = labelRefsOf(ctx, details.droppedLabelIds);
  }
  if (
    action.startsWith("task_comment.") &&
    !Object.hasOwn(out, "body") &&
    typeof details.commentId === "string"
  ) {
    const comment = ctx.db
      .select({ body: schema.taskComments.body })
      .from(schema.taskComments)
      .where(eq(schema.taskComments.id, details.commentId))
      .get();
    if (comment) out.body = comment.body;
  }
  if (action === "task.mentioned" && typeof details.sourceTaskId === "string") {
    const source = ctx.db
      .select({
        id: schema.tasks.id,
        number: schema.tasks.number,
        title: schema.tasks.title,
        status: schema.tasks.status,
        stageId: schema.tasks.stageId,
        boardId: schema.tasks.boardId,
        deletedAt: schema.tasks.deletedAt,
        key: schema.boards.key,
      })
      .from(schema.tasks)
      .innerJoin(schema.boards, eq(schema.boards.id, schema.tasks.boardId))
      .where(eq(schema.tasks.id, details.sourceTaskId))
      .get();
    const commentId = typeof details.commentId === "string" ? details.commentId : null;
    const comment =
      commentId === null
        ? null
        : (ctx.db
            .select({ id: schema.taskComments.id, deletedAt: schema.taskComments.deletedAt })
            .from(schema.taskComments)
            .where(eq(schema.taskComments.id, commentId))
            .get() ?? null);
    const sourceDeleted =
      !source ||
      Boolean(source.deletedAt) ||
      (commentId !== null && (!comment || Boolean(comment.deletedAt)));
    out.sourceDeleted = sourceDeleted;
    out.sourceTask = source
      ? {
          id: source.id,
          identifier: taskIdentifierOf(source.key, source.number),
          title: source.title,
          status: source.status === "done" ? "done" : "open",
          stageId: source.stageId,
          boardId: source.boardId,
          deleted: Boolean(source.deletedAt),
        }
      : null;
    out.sourceTitle = out.sourceTitle ?? source?.title ?? null;
    out.sourceIdentifier = source ? taskIdentifierOf(source.key, source.number) : out.sourceIdentifier;
  }
  return out;
}

/** Appends one row to the immutable task/board log. Names and values are stored as written. */
export function logActivity(ctx: Ctx, entry: ActivityInput): string {
  const id = randomUUID();
  ctx.db
    .insert(schema.taskActivity)
    .values({
      id,
      taskId: entry.taskId ?? null,
      boardId: entry.boardId ?? null,
      action: entry.action,
      actor: entry.actor ?? ctx.actor,
      details: enrichActivityDetails(ctx, entry.action, entry.details),
      batchId: entry.batchId ?? null,
      at: ctx.now().toISOString(),
    })
    .run();
  return id;
}

const NOTES_MERGE_WINDOW_MS = 10 * 60_000;

/**
 * Logs a notes-only save by the owner. When the newest activity row of this task is the owner's own
 * notes-only save less than ten minutes old, its `to` grows instead of adding a row; the first `from`
 * stays. Agent rows and batch rows are never merged. `at` is left unchanged so cursor paging stays stable.
 */
export function logNotesSaveActivity(
  ctx: Ctx,
  taskId: string,
  boardId: string | null,
  from: string | null,
  to: string | null,
): void {
  if (!ctx.actor.startsWith("token:")) {
    const latest = ctx.db
      .select()
      .from(schema.taskActivity)
      .where(eq(schema.taskActivity.taskId, taskId))
      .orderBy(desc(schema.taskActivity.at), sql`rowid desc`)
      .limit(1)
      .get();
    if (
      latest &&
      latest.action === "task.updated" &&
      latest.actor === ctx.actor &&
      latest.batchId === null &&
      isDict(latest.details)
    ) {
      const changes = latest.details.changes;
      const notes = isDict(changes) && Object.keys(changes).length === 1 ? changes.notes : null;
      const age = ctx.now().getTime() - Date.parse(latest.at);
      if (isDict(notes) && age >= 0 && age < NOTES_MERGE_WINDOW_MS) {
        const firstFrom = typeof notes.from === "string" ? notes.from : null;
        ctx.db
          .update(schema.taskActivity)
          .set({ details: { ...latest.details, changes: { notes: { from: firstFrom, to } } } })
          .where(eq(schema.taskActivity.id, latest.id))
          .run();
        return;
      }
    }
  }
  logActivity(ctx, {
    taskId,
    boardId,
    action: "task.updated",
    details: { changes: { notes: { from, to } } },
  });
}

export type ActivityQuery = { taskId?: string; boardId?: string; limit: number; offset?: number };

/** Hides mention entries whose mention was removed or whose comment was deleted on its own. */
function visibleActivitySql() {
  const A = schema.taskActivity;
  return sql`(
    ${A.action} <> 'task.mentioned'
    or exists (
      select 1
      from task_mentions m
      join tasks src on src.id = m.source_task_id
      left join task_comments c on c.id = m.source_comment_id
      where m.target_task_id = ${A.taskId}
        and m.source_task_id = json_extract(${A.details}, '$.sourceTaskId')
        and (
          (json_extract(${A.details}, '$.commentId') is null and m.source_comment_id is null)
          or m.source_comment_id = json_extract(${A.details}, '$.commentId')
        )
        and (
          m.source_comment_id is null
          or c.deleted_at is null
          or (src.deleted_at is not null and c.delete_batch_id = src.delete_batch_id)
        )
    )
  )`;
}

/** Newest-first activity log, either for one task or for one board. */
export function listActivity(ctx: Ctx, opts: ActivityQuery): TaskActivityEntry[] {
  if (!opts.taskId && !opts.boardId) throw new ServiceError("invalid", "Pass taskId or boardId");
  const taskId = opts.taskId ? resolveTaskId(ctx, opts.taskId) : undefined;
  const boardId = opts.boardId ? (resolveBoardId(ctx, opts.boardId) ?? opts.boardId) : undefined;
  const where = [
    ...(taskId ? [eq(schema.taskActivity.taskId, taskId)] : []),
    ...(boardId ? [eq(schema.taskActivity.boardId, boardId)] : []),
    visibleActivitySql(),
  ];
  return ctx.db
    .select()
    .from(schema.taskActivity)
    .where(and(...where))
    .orderBy(desc(schema.taskActivity.at), sql`rowid desc`)
    .limit(opts.limit)
    .offset(opts.offset ?? 0)
    .all()
    .map((row) => ({
      ...row,
      details: enrichActivityDetails(ctx, row.action, row.details),
    }));
}

export function countActivity(ctx: Ctx, opts: { taskId?: string; boardId?: string }): number {
  if (!opts.taskId && !opts.boardId) throw new ServiceError("invalid", "Pass taskId or boardId");
  const taskId = opts.taskId ? resolveTaskId(ctx, opts.taskId) : undefined;
  const boardId = opts.boardId ? (resolveBoardId(ctx, opts.boardId) ?? opts.boardId) : undefined;
  const where = [
    ...(taskId ? [eq(schema.taskActivity.taskId, taskId)] : []),
    ...(boardId ? [eq(schema.taskActivity.boardId, boardId)] : []),
    visibleActivitySql(),
  ];
  return (
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(schema.taskActivity)
      .where(and(...where))
      .get()?.n ?? 0
  );
}
