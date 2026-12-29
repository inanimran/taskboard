import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, snapshot, tx } from "../ctx";
import { normalizeSuggestedAnswers } from "../inputs";
import { logActivity } from "./activity";
import { canManageComment } from "./commentAccess";
import { lockTask, lockTasks } from "./locks";
import { loadCommentMentions, syncMentions, type TaskMentionRef } from "./mentions";
import { answerOpenQuestions, isHumanActor, reopenQuestionsAnsweredBy } from "./questions";
import { diff } from "./shared";
import { resolveTaskId } from "./taskRows";
import { batchIdOf, restoreBatch, softDelete } from "./trash";

export type TaskComment = Omit<typeof schema.taskComments.$inferSelect, "seq" | "workspaceId"> & {
  mentions: TaskMentionRef[];
};

function commentFields(row: typeof schema.taskComments.$inferSelect): Omit<TaskComment, "mentions"> {
  const { seq: _seq, workspaceId: _workspaceId, ...comment } = row;
  return comment;
}

async function withMentions(
  ctx: Ctx,
  row: typeof schema.taskComments.$inferSelect,
  map?: Map<string, TaskMentionRef[]>,
): Promise<TaskComment> {
  const mentions = map
    ? (map.get(row.id) ?? [])
    : ((await loadCommentMentions(ctx, [row.id])).get(row.id) ?? []);
  return { ...commentFields(row), mentions };
}

const C = schema.taskComments;

export type CommentPage = { limit: number; offset: number };

/** Live comments of a task, oldest first. */
export async function listComments(ctx: Ctx, taskId: string, page?: CommentPage): Promise<TaskComment[]> {
  return await snapshot(ctx, async (ctx) => {
    const id = await resolveTaskId(ctx, taskId);
    const query = ctx.db
      .select()
      .from(C)
      .where(and(eq(C.taskId, id), isNull(C.deletedAt)))
      .orderBy(asc(C.createdAt), asc(C.seq));
    const rows = await (page ? query.limit(page.limit).offset(page.offset) : query);
    const mentions = await loadCommentMentions(
      ctx,
      rows.map((row) => row.id),
    );
    const out: TaskComment[] = [];
    for (const row of rows) out.push(await withMentions(ctx, row, mentions));
    return out;
  });
}

export async function countComments(ctx: Ctx, taskId: string): Promise<number> {
  return await snapshot(ctx, async (ctx) => {
    const id = await resolveTaskId(ctx, taskId);
    const [row] = await ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(C)
      .where(and(eq(C.taskId, id), isNull(C.deletedAt)));
    return Number(row?.n ?? 0);
  });
}

/** One live comment with its mentions, or null when it is missing or trashed. */
export async function getComment(ctx: Ctx, id: string): Promise<TaskComment | null> {
  const [row] = await ctx.db
    .select()
    .from(C)
    .where(and(eq(C.id, id), isNull(C.deletedAt)))
    .limit(1);
  return row ? await withMentions(ctx, row) : null;
}

/** Locks a comment's task and returns the live comment as it is now. */
async function lockComment(ctx: Ctx, id: string): Promise<typeof C.$inferSelect> {
  const read = async () => {
    const [row] = await ctx.db
      .select()
      .from(C)
      .where(and(eq(C.id, id), isNull(C.deletedAt)))
      .limit(1);
    if (!row) throw new ServiceError("not_found", "Comment not found");
    return row;
  };
  await lockTasks(ctx, [(await read()).taskId]);
  return await read();
}

export type CommentCreateOptions = { needsAnswer?: boolean; suggestedAnswers?: string[] | null };

export async function createComment(
  ctx: Ctx,
  taskId: string,
  body: string,
  opts: CommentCreateOptions = {},
): Promise<TaskComment> {
  return tx(ctx, async (ctx) => {
    const task = await lockTask(ctx, taskId);
    const text = body.trim();
    if (!text) throw new ServiceError("invalid", "Write a comment first");
    const id = randomUUID();
    const nowIso = ctx.now().toISOString();
    const needsAnswer = Boolean(opts.needsAnswer);
    const suggestedAnswers = normalizeSuggestedAnswers(opts.suggestedAnswers);
    if (suggestedAnswers && !needsAnswer) {
      throw new ServiceError("invalid", "suggestedAnswers is only allowed together with needsAnswer");
    }
    await ctx.db.insert(C).values({
      id,
      taskId: task.id,
      body: text,
      authorLabel: ctx.actor,
      authorUserId: ctx.userId,
      needsAnswer,
      suggestedAnswers,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    // Any later comment by a person answers questions that were open before it.
    if (isHumanActor(ctx.actor)) await answerOpenQuestions(ctx, task.id, nowIso, id);
    await syncMentions(ctx, task.id, id, text);
    const [comment] = await ctx.db.select().from(C).where(eq(C.id, id)).limit(1);
    if (!comment) throw new ServiceError("not_found", "Comment not found");
    emitChange(ctx, { entity: "comment", id, boardId: task.boardId, action: "created" });
    await logActivity(ctx, {
      taskId: task.id,
      boardId: task.boardId,
      action: "task_comment.created",
      details: { commentId: id, body: text, ...(needsAnswer ? { needsAnswer: true } : {}) },
    });
    return await withMentions(ctx, comment);
  });
}

/** Dismisses an open question comment. Idempotent; undoDismissQuestion restores it. */
export async function dismissQuestion(ctx: Ctx, id: string): Promise<TaskComment> {
  return tx(ctx, async (ctx) => {
    const before = await lockComment(ctx, id);
    if (!before.needsAnswer) throw new ServiceError("invalid", "That comment is not a question");
    if (before.dismissedAt) return await withMentions(ctx, before);
    if (before.answeredAt) return await withMentions(ctx, before);
    const nowIso = ctx.now().toISOString();
    await ctx.db.update(C).set({ dismissedAt: nowIso, updatedAt: nowIso }).where(eq(C.id, id));
    const [after] = await ctx.db.select().from(C).where(eq(C.id, id)).limit(1);
    if (!after) throw new ServiceError("not_found", "Comment not found");
    const [task] = await ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, after.taskId))
      .limit(1);
    emitChange(ctx, { entity: "comment", id, boardId: task?.boardId ?? null, action: "updated" });
    return await withMentions(ctx, after);
  });
}

/** Undoes a dismissal, unless the question was already answered or otherwise closed. */
export async function undoDismissQuestion(ctx: Ctx, id: string): Promise<TaskComment> {
  return tx(ctx, async (ctx) => {
    const before = await lockComment(ctx, id);
    if (!before.needsAnswer) throw new ServiceError("invalid", "That comment is not a question");
    if (!before.dismissedAt || before.answeredAt) return await withMentions(ctx, before);
    const nowIso = ctx.now().toISOString();
    await ctx.db.update(C).set({ dismissedAt: null, updatedAt: nowIso }).where(eq(C.id, id));
    const [after] = await ctx.db.select().from(C).where(eq(C.id, id)).limit(1);
    if (!after) throw new ServiceError("not_found", "Comment not found");
    const [task] = await ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, after.taskId))
      .limit(1);
    emitChange(ctx, { entity: "comment", id, boardId: task?.boardId ?? null, action: "updated" });
    return await withMentions(ctx, after);
  });
}

export type CommentUpdateExpected = { body: string };
export type CommentUpdatePatch = { body: string; expected?: CommentUpdateExpected };

/**
 * Edits a comment's body; only its author may change the words. With `expected`, a mismatch with
 * the stored text fails with `stale_write` before any change; saving the already-stored text is not
 * a conflict.
 */
export function updateComment(ctx: Ctx, id: string, patch: CommentUpdatePatch): Promise<TaskComment>;
export function updateComment(
  ctx: Ctx,
  id: string,
  body: string,
  opts?: { expected?: CommentUpdateExpected },
): Promise<TaskComment>;
export async function updateComment(
  ctx: Ctx,
  id: string,
  input: string | CommentUpdatePatch,
  opts: { expected?: CommentUpdateExpected } = {},
): Promise<TaskComment> {
  const body = typeof input === "string" ? input : input.body;
  const expected = typeof input === "string" ? opts.expected : input.expected;
  return tx(ctx, async (ctx) => {
    const before = await lockComment(ctx, id);
    const actorIsAgent = !isHumanActor(ctx.actor);
    const authorIsAgent = before.authorLabel ? !isHumanActor(before.authorLabel) : false;
    const samePerson =
      !actorIsAgent && !authorIsAgent && ctx.userId !== null && before.authorUserId === ctx.userId;
    const sameAgent = actorIsAgent && before.authorUserId === ctx.userId && before.authorLabel === ctx.actor;
    if (!samePerson && !sameAgent) {
      throw new ServiceError("forbidden", "You can only edit your own comments.");
    }
    const text = body.trim();
    if (!text) throw new ServiceError("invalid", "Write a comment first");
    if (expected && before.body !== expected.body && before.body !== text) {
      throw new ServiceError("stale_write", "Comment text changed since you started editing", {
        comment: commentFields(before),
      });
    }
    await ctx.db.update(C).set({ body: text, updatedAt: ctx.now().toISOString() }).where(eq(C.id, id));
    if (before.body !== text) await syncMentions(ctx, before.taskId, id, text);
    const [after] = await ctx.db.select().from(C).where(eq(C.id, id)).limit(1);
    if (!after) throw new ServiceError("not_found", "Comment not found");
    const [task] = await ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, after.taskId))
      .limit(1);
    const boardId = task?.boardId ?? null;
    emitChange(ctx, { entity: "comment", id, boardId, action: "updated" });
    await logActivity(ctx, {
      taskId: after.taskId,
      boardId,
      action: "task_comment.updated",
      details: { commentId: id, changes: diff(before, after) },
    });
    return await withMentions(ctx, after);
  });
}

export async function deleteComment(ctx: Ctx, id: string): Promise<boolean> {
  return tx(ctx, async (ctx) => {
    const comment = await lockComment(ctx, id);
    if (!(await canManageComment(ctx, comment))) {
      throw new ServiceError("forbidden", "You can only delete your own comments.");
    }
    const deleted = await softDelete(ctx, "comment", id);
    if (deleted) await reopenQuestionsAnsweredBy(ctx, comment);
    const [task] = await ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, comment.taskId))
      .limit(1);
    await logActivity(ctx, {
      taskId: comment.taskId,
      boardId: task?.boardId ?? null,
      action: "task_comment.deleted",
      details: { commentId: id, body: comment.body },
    });
    for (const target of await ctx.db
      .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
      .from(schema.taskMentions)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskMentions.targetTaskId))
      .where(eq(schema.taskMentions.sourceCommentId, id))) {
      emitChange(ctx, { entity: "task", id: target.id, boardId: target.boardId, action: "updated" });
    }
    return deleted;
  });
}

export async function restoreComment(ctx: Ctx, id: string) {
  return await restoreBatch(ctx, batchIdOf("comment", id));
}
