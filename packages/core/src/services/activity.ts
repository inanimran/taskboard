import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, desc, eq, sql } from "drizzle-orm";
import { type Ctx, snapshot } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import type { NewRow } from "../workspaceDb";
import { resolveBoardId } from "./boards";
import { namesOf } from "./names";
import { resolveTaskId } from "./taskRows";
import { insertMany, isDict } from "./util";

export type TaskActivityEntry = Omit<typeof schema.taskActivity.$inferSelect, "seq" | "workspaceId">;

export type ActivityInput = {
  taskId?: string | null;
  boardId?: string | null;
  action: string;
  actor?: string | null;
  userId?: string | null;
  details?: Record<string, unknown> | null;
  batchId?: string | null;
};

export type PendingActivity = ActivityInput & { id?: string };

type Dict = Record<string, unknown>;

type ActivityTaskRef = { id: string; identifier: string; title: string | null };
type ActivityLabelRef = { id: string; name: string };

/** Names already looked up, so that many entries about the same stage or person ask for it once. */
type Known = Map<string, unknown>;

async function once<T>(known: Known, key: string, find: () => Promise<T>): Promise<T> {
  if (!known.has(key)) known.set(key, await find());
  return known.get(key) as T;
}

async function stageNameOf(ctx: Ctx, known: Known, raw: unknown): Promise<string | null> {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return String(raw);
  return await once(known, `stage:${raw}`, async () => {
    const [row] = await ctx.ws
      .select({ name: schema.boardStages.name })
      .from(schema.boardStages)
      .where(eq(schema.boardStages.id, raw))
      .limit(1);
    return row?.name ?? raw;
  });
}

async function labelRefOf(ctx: Ctx, known: Known, id: string): Promise<ActivityLabelRef> {
  return await once(known, `label:${id}`, async () => {
    const [row] = await ctx.ws
      .select({ name: schema.labels.name })
      .from(schema.labels)
      .where(eq(schema.labels.id, id))
      .limit(1);
    return { id, name: row?.name ?? id };
  });
}

async function labelRefsOf(ctx: Ctx, known: Known, raw: unknown): Promise<ActivityLabelRef[]> {
  if (!Array.isArray(raw)) return [];
  const out: ActivityLabelRef[] = [];
  for (const id of raw) {
    if (typeof id === "string") out.push(await labelRefOf(ctx, known, id));
  }
  return out;
}

async function boardRefOf(
  ctx: Ctx,
  known: Known,
  raw: unknown,
): Promise<{ id: string; name: string } | null> {
  if (typeof raw !== "string" || !raw) return null;
  return await once(known, `board:${raw}`, async () => {
    const [row] = await ctx.ws
      .select({ name: schema.boards.name })
      .from(schema.boards)
      .where(eq(schema.boards.id, raw))
      .limit(1);
    return { id: raw, name: row?.name ?? raw };
  });
}

async function userRefOf(
  ctx: Ctx,
  known: Known,
  raw: unknown,
): Promise<{ id: string; username: string } | null> {
  if (typeof raw !== "string" || !raw) return null;
  return await once(known, `user:${raw}`, async () => ({
    id: raw,
    username: (await namesOf(ctx, [raw])).get(raw)?.username ?? raw,
  }));
}

async function taskRefOf(ctx: Ctx, raw: unknown): Promise<ActivityTaskRef | null> {
  if (typeof raw !== "string" || !raw) return null;
  const [row] = await ctx.ws
    .select({
      id: schema.tasks.id,
      title: schema.tasks.title,
      number: schema.tasks.number,
      boardId: schema.tasks.boardId,
    })
    .from(schema.tasks)
    .where(eq(schema.tasks.id, raw))
    .limit(1);
  if (!row) return { id: raw, identifier: raw, title: null };
  const [board] = await ctx.ws
    .select({ key: schema.boards.key })
    .from(schema.boards)
    .where(eq(schema.boards.id, row.boardId))
    .limit(1);
  return {
    id: row.id,
    identifier: taskIdentifierOf(board?.key ?? "TSK", row.number),
    title: row.title,
  };
}

async function enrichChanges(ctx: Ctx, known: Known, changes: Dict): Promise<Dict> {
  const next: Dict = { ...changes };
  const stage = changes.stageId;
  if (isDict(stage) && (!Object.hasOwn(stage, "fromName") || !Object.hasOwn(stage, "toName"))) {
    next.stageId = {
      ...stage,
      fromName: Object.hasOwn(stage, "fromName") ? stage.fromName : await stageNameOf(ctx, known, stage.from),
      toName: Object.hasOwn(stage, "toName") ? stage.toName : await stageNameOf(ctx, known, stage.to),
    };
  }
  const board = changes.boardId;
  if (isDict(board) && (!Object.hasOwn(board, "fromBoard") || !Object.hasOwn(board, "toBoard"))) {
    next.boardId = {
      ...board,
      fromBoard: Object.hasOwn(board, "fromBoard")
        ? board.fromBoard
        : await boardRefOf(ctx, known, board.from),
      toBoard: Object.hasOwn(board, "toBoard") ? board.toBoard : await boardRefOf(ctx, known, board.to),
    };
  }
  const parent = changes.parentTaskId;
  if (isDict(parent) && (!Object.hasOwn(parent, "fromTask") || !Object.hasOwn(parent, "toTask"))) {
    next.parentTaskId = {
      ...parent,
      fromTask: Object.hasOwn(parent, "fromTask") ? parent.fromTask : await taskRefOf(ctx, parent.from),
      toTask: Object.hasOwn(parent, "toTask") ? parent.toTask : await taskRefOf(ctx, parent.to),
    };
  }
  const labels = changes.labels;
  if (isDict(labels) && (!Object.hasOwn(labels, "fromLabels") || !Object.hasOwn(labels, "toLabels"))) {
    next.labels = {
      ...labels,
      fromLabels: Object.hasOwn(labels, "fromLabels")
        ? labels.fromLabels
        : await labelRefsOf(ctx, known, labels.from),
      toLabels: Object.hasOwn(labels, "toLabels")
        ? labels.toLabels
        : await labelRefsOf(ctx, known, labels.to),
    };
  }
  const assignee = changes.assigneeId;
  if (isDict(assignee) && (!Object.hasOwn(assignee, "fromUser") || !Object.hasOwn(assignee, "toUser"))) {
    next.assigneeId = {
      ...assignee,
      fromUser: Object.hasOwn(assignee, "fromUser")
        ? assignee.fromUser
        : await userRefOf(ctx, known, assignee.from),
      toUser: Object.hasOwn(assignee, "toUser") ? assignee.toUser : await userRefOf(ctx, known, assignee.to),
    };
  }
  return next;
}

/**
 * Adds resolved names/identifiers for the ids an activity entry refers to. New entries store the
 * snapshot in `details`, so later renames and deletes keep the names as they were at the change.
 */
export async function enrichActivityDetails(
  ctx: Ctx,
  action: string,
  details: Record<string, unknown> | null | undefined,
  known: Known = new Map(),
): Promise<Record<string, unknown> | null> {
  if (!details) return null;
  const out: Record<string, unknown> = { ...details };
  if (isDict(details.changes)) out.changes = await enrichChanges(ctx, known, details.changes);
  if (
    action === "task.labels_set" &&
    (!Object.hasOwn(out, "fromLabels") || !Object.hasOwn(out, "toLabels"))
  ) {
    out.fromLabels = Object.hasOwn(out, "fromLabels")
      ? out.fromLabels
      : await labelRefsOf(ctx, known, out.from);
    out.toLabels = Object.hasOwn(out, "toLabels") ? out.toLabels : await labelRefsOf(ctx, known, out.to);
  }
  if (
    action === "task.depends_on_set" &&
    (!Object.hasOwn(out, "fromTasks") || !Object.hasOwn(out, "toTasks"))
  ) {
    const refs = async (raw: unknown): Promise<ActivityTaskRef[]> => {
      if (!Array.isArray(raw)) return [];
      const result: ActivityTaskRef[] = [];
      for (const id of raw) {
        if (typeof id !== "string") continue;
        const ref = await taskRefOf(ctx, id);
        if (ref) result.push(ref);
      }
      return result;
    };
    out.fromTasks = Object.hasOwn(out, "fromTasks") ? out.fromTasks : await refs(out.from);
    out.toTasks = Object.hasOwn(out, "toTasks") ? out.toTasks : await refs(out.to);
  }
  if (Array.isArray(details.droppedLabelIds) && !Object.hasOwn(out, "droppedLabels")) {
    out.droppedLabels = await labelRefsOf(ctx, known, details.droppedLabelIds);
  }
  if (
    action === "task.created" &&
    typeof details.assigneeId === "string" &&
    !Object.hasOwn(out, "assignee")
  ) {
    out.assignee = await userRefOf(ctx, known, details.assigneeId);
  }
  if (
    action.startsWith("task_comment.") &&
    !Object.hasOwn(out, "body") &&
    typeof details.commentId === "string"
  ) {
    const [comment] = await ctx.ws
      .select({ body: schema.taskComments.body })
      .from(schema.taskComments)
      .where(eq(schema.taskComments.id, details.commentId))
      .limit(1);
    if (comment) out.body = comment.body;
  }
  if (action === "task.mentioned" && typeof details.sourceTaskId === "string") {
    const [source] = await ctx.ws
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
      .limit(1);
    const commentId = typeof details.commentId === "string" ? details.commentId : null;
    let comment: { id: string; deletedAt: string | null } | undefined;
    if (commentId !== null) {
      const rows = await ctx.ws
        .select({ id: schema.taskComments.id, deletedAt: schema.taskComments.deletedAt })
        .from(schema.taskComments)
        .where(eq(schema.taskComments.id, commentId))
        .limit(1);
      comment = rows[0];
    }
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
export async function logActivity(ctx: Ctx, entry: ActivityInput): Promise<string> {
  const id = randomUUID();
  await ctx.ws.insert(schema.taskActivity).values({
    id,
    taskId: entry.taskId ?? null,
    boardId: entry.boardId ?? null,
    action: entry.action,
    actor: entry.actor ?? ctx.actor,
    userId: entry.userId !== undefined ? entry.userId : ctx.userId,
    details: await enrichActivityDetails(ctx, entry.action, entry.details),
    batchId: entry.batchId ?? null,
    at: ctx.now().toISOString(),
  });
  return id;
}

/** Inserts several activity entries in multi-row chunks, keeping their order and enrichment. */
export async function logActivities(ctx: Ctx, entries: PendingActivity[]): Promise<string[]> {
  const rows: NewRow<typeof schema.taskActivity>[] = [];
  const ids: string[] = [];
  const known: Known = new Map();
  for (const entry of entries) {
    const id = entry.id ?? randomUUID();
    ids.push(id);
    rows.push({
      id,
      taskId: entry.taskId ?? null,
      boardId: entry.boardId ?? null,
      action: entry.action,
      actor: entry.actor ?? ctx.actor,
      userId: entry.userId !== undefined ? entry.userId : ctx.userId,
      details: await enrichActivityDetails(ctx, entry.action, entry.details, known),
      batchId: entry.batchId ?? null,
      at: ctx.now().toISOString(),
    });
  }
  await insertMany(ctx, schema.taskActivity, rows);
  return ids;
}

const NOTES_MERGE_WINDOW_MS = 10 * 60_000;

/**
 * Logs a notes-only save by the owner. When the newest activity row of this task is the owner's own
 * notes-only save less than ten minutes old, its `to` grows instead of adding a row; the first `from`
 * stays. Agent rows and batch rows are never merged. `at` is left unchanged so cursor paging stays stable.
 */
export async function logNotesSaveActivity(
  ctx: Ctx,
  taskId: string,
  boardId: string | null,
  from: string | null,
  to: string | null,
): Promise<void> {
  if (!ctx.actor.startsWith("token:")) {
    const [latest] = await ctx.ws
      .select()
      .from(schema.taskActivity)
      .where(eq(schema.taskActivity.taskId, taskId))
      .orderBy(desc(schema.taskActivity.at), desc(schema.taskActivity.seq))
      .limit(1);
    if (
      latest &&
      latest.action === "task.updated" &&
      latest.actor === ctx.actor &&
      latest.userId === ctx.userId &&
      latest.batchId === null &&
      isDict(latest.details)
    ) {
      const changes = latest.details.changes;
      const notes = isDict(changes) && Object.keys(changes).length === 1 ? changes.notes : null;
      const age = ctx.now().getTime() - Date.parse(latest.at);
      if (isDict(notes) && age >= 0 && age < NOTES_MERGE_WINDOW_MS) {
        const firstFrom = typeof notes.from === "string" ? notes.from : null;
        await ctx.ws
          .update(schema.taskActivity)
          .set({ details: { ...latest.details, changes: { notes: { from: firstFrom, to } } } })
          .where(eq(schema.taskActivity.id, latest.id));
        return;
      }
    }
  }
  await logActivity(ctx, {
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
      join tasks src on src.workspace_id = m.workspace_id and src.id = m.source_task_id
      left join task_comments c on c.workspace_id = m.workspace_id and c.id = m.source_comment_id
      where m.workspace_id = ${A.workspaceId}
        and m.target_task_id = ${A.taskId}
        and m.source_task_id = ${A.details}->>'sourceTaskId'
        and (
          (${A.details}->>'commentId' is null and m.source_comment_id is null)
          or m.source_comment_id = ${A.details}->>'commentId'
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
export async function listActivity(ctx: Ctx, opts: ActivityQuery): Promise<TaskActivityEntry[]> {
  return await snapshot(ctx, async (ctx) => {
    if (!opts.taskId && !opts.boardId) throw new ServiceError("invalid", "Pass taskId or boardId");
    const taskId = opts.taskId ? await resolveTaskId(ctx, opts.taskId) : undefined;
    const boardId = opts.boardId ? ((await resolveBoardId(ctx, opts.boardId)) ?? opts.boardId) : undefined;
    const where = [
      ...(taskId ? [eq(schema.taskActivity.taskId, taskId)] : []),
      ...(boardId ? [eq(schema.taskActivity.boardId, boardId)] : []),
      visibleActivitySql(),
    ];
    const rows = await ctx.ws
      .select()
      .from(schema.taskActivity)
      .where(and(...where))
      .orderBy(desc(schema.taskActivity.at), desc(schema.taskActivity.seq))
      .limit(opts.limit)
      .offset(opts.offset ?? 0);
    const out: TaskActivityEntry[] = [];
    for (const row of rows) {
      const { seq: _seq, workspaceId: _workspaceId, ...entry } = row;
      out.push({
        ...entry,
        details: await enrichActivityDetails(ctx, row.action, row.details),
      });
    }
    return out;
  });
}

export async function countActivity(ctx: Ctx, opts: { taskId?: string; boardId?: string }): Promise<number> {
  return await snapshot(ctx, async (ctx) => {
    if (!opts.taskId && !opts.boardId) throw new ServiceError("invalid", "Pass taskId or boardId");
    const taskId = opts.taskId ? await resolveTaskId(ctx, opts.taskId) : undefined;
    const boardId = opts.boardId ? ((await resolveBoardId(ctx, opts.boardId)) ?? opts.boardId) : undefined;
    const where = [
      ...(taskId ? [eq(schema.taskActivity.taskId, taskId)] : []),
      ...(boardId ? [eq(schema.taskActivity.boardId, boardId)] : []),
      visibleActivitySql(),
    ];
    const [row] = await ctx.ws
      .select({ n: sql<number>`count(*)` })
      .from(schema.taskActivity)
      .where(and(...where));
    return Number(row?.n ?? 0);
  });
}
