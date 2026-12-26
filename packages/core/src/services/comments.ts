import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { normalizeSuggestedAnswers } from "../inputs";
import { logActivity } from "./activity";
import { loadCommentMentions, syncMentions, type TaskMentionRef } from "./mentions";
import { answerOpenQuestions, isOwnerActor, reopenQuestionsAnsweredBy } from "./questions";
import { diff } from "./shared";
import { requireTaskRow, resolveTaskId } from "./taskRows";
import { batchIdOf, restoreBatch, softDelete } from "./trash";

export type TaskComment = typeof schema.taskComments.$inferSelect & { mentions: TaskMentionRef[] };

function withMentions(
  ctx: Ctx,
  row: typeof schema.taskComments.$inferSelect,
  map?: Map<string, TaskMentionRef[]>,
): TaskComment {
  const mentions = map ? (map.get(row.id) ?? []) : (loadCommentMentions(ctx, [row.id]).get(row.id) ?? []);
  return { ...row, mentions };
}

const C = schema.taskComments;

export type CommentPage = { limit: number; offset: number };

/** Live comments of a task, oldest first. */
export function listComments(ctx: Ctx, taskId: string, page?: CommentPage): TaskComment[] {
  const id = resolveTaskId(ctx, taskId);
  const query = ctx.db
    .select()
    .from(C)
    .where(and(eq(C.taskId, id), isNull(C.deletedAt)))
    .orderBy(asc(C.createdAt), sql`rowid asc`);
  const rows = (page ? query.limit(page.limit).offset(page.offset) : query).all();
  const mentions = loadCommentMentions(
    ctx,
    rows.map((row) => row.id),
  );
  return rows.map((row) => withMentions(ctx, row, mentions));
}

export function countComments(ctx: Ctx, taskId: string): number {
  const id = resolveTaskId(ctx, taskId);
  return (
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(C)
      .where(and(eq(C.taskId, id), isNull(C.deletedAt)))
      .get()?.n ?? 0
  );
}

/** One live comment with its mentions, or null when it is missing or trashed. */
export function getComment(ctx: Ctx, id: string): TaskComment | null {
  const row = ctx.db
    .select()
    .from(C)
    .where(and(eq(C.id, id), isNull(C.deletedAt)))
    .get();
  return row ? withMentions(ctx, row) : null;
}

export type CommentCreateOptions = { needsAnswer?: boolean; suggestedAnswers?: string[] | null };

export function createComment(
  ctx: Ctx,
  taskId: string,
  body: string,
  opts: CommentCreateOptions = {},
): TaskComment {
  return tx(ctx, () => {
    const task = requireTaskRow(ctx, taskId);
    const text = body.trim();
    if (!text) throw new ServiceError("invalid", "Write a comment first");
    const id = randomUUID();
    const nowIso = ctx.now().toISOString();
    const needsAnswer = Boolean(opts.needsAnswer);
    const suggestedAnswers = normalizeSuggestedAnswers(opts.suggestedAnswers);
    if (suggestedAnswers && !needsAnswer) {
      throw new ServiceError("invalid", "suggestedAnswers is only allowed together with needsAnswer");
    }
    ctx.db
      .insert(C)
      .values({
        id,
        taskId: task.id,
        body: text,
        authorLabel: ctx.actor,
        needsAnswer,
        suggestedAnswers,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    // Any later comment by the owner answers questions that were open before it.
    if (isOwnerActor(ctx.actor)) answerOpenQuestions(ctx, task.id, nowIso, id);
    syncMentions(ctx, task.id, id, text);
    const comment = ctx.db.select().from(C).where(eq(C.id, id)).get();
    if (!comment) throw new ServiceError("not_found", "Comment not found");
    emitChange(ctx, { entity: "comment", id, boardId: task.boardId, action: "created" });
    logActivity(ctx, {
      taskId: task.id,
      boardId: task.boardId,
      action: "task_comment.created",
      details: { commentId: id, body: text, ...(needsAnswer ? { needsAnswer: true } : {}) },
    });
    return withMentions(ctx, comment);
  });
}

/** Dismisses an open question comment. Idempotent; undoDismissQuestion restores it. */
export function dismissQuestion(ctx: Ctx, id: string): TaskComment {
  return tx(ctx, () => {
    const before = ctx.db
      .select()
      .from(C)
      .where(and(eq(C.id, id), isNull(C.deletedAt)))
      .get();
    if (!before) throw new ServiceError("not_found", "Comment not found");
    if (!before.needsAnswer) throw new ServiceError("invalid", "That comment is not a question");
    if (before.dismissedAt) return withMentions(ctx, before);
    if (before.answeredAt) return withMentions(ctx, before);
    const nowIso = ctx.now().toISOString();
    ctx.db.update(C).set({ dismissedAt: nowIso, updatedAt: nowIso }).where(eq(C.id, id)).run();
    const after = ctx.db.select().from(C).where(eq(C.id, id)).get();
    if (!after) throw new ServiceError("not_found", "Comment not found");
    const task = ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, after.taskId))
      .get();
    emitChange(ctx, { entity: "comment", id, boardId: task?.boardId ?? null, action: "updated" });
    return withMentions(ctx, after);
  });
}

/** Undoes a dismissal, unless the question was already answered or otherwise closed. */
export function undoDismissQuestion(ctx: Ctx, id: string): TaskComment {
  return tx(ctx, () => {
    const before = ctx.db
      .select()
      .from(C)
      .where(and(eq(C.id, id), isNull(C.deletedAt)))
      .get();
    if (!before) throw new ServiceError("not_found", "Comment not found");
    if (!before.needsAnswer) throw new ServiceError("invalid", "That comment is not a question");
    if (!before.dismissedAt || before.answeredAt) return withMentions(ctx, before);
    const nowIso = ctx.now().toISOString();
    ctx.db.update(C).set({ dismissedAt: null, updatedAt: nowIso }).where(eq(C.id, id)).run();
    const after = ctx.db.select().from(C).where(eq(C.id, id)).get();
    if (!after) throw new ServiceError("not_found", "Comment not found");
    const task = ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, after.taskId))
      .get();
    emitChange(ctx, { entity: "comment", id, boardId: task?.boardId ?? null, action: "updated" });
    return withMentions(ctx, after);
  });
}

export type CommentUpdateExpected = { body: string };
export type CommentUpdatePatch = { body: string; expected?: CommentUpdateExpected };

/**
 * Edits a comment's body; only its author may change the words. With `expected`, a mismatch with
 * the stored text fails with `stale_write` before any change; saving the already-stored text is not
 * a conflict.
 */
export function updateComment(ctx: Ctx, id: string, patch: CommentUpdatePatch): TaskComment;
export function updateComment(
  ctx: Ctx,
  id: string,
  body: string,
  opts?: { expected?: CommentUpdateExpected },
): TaskComment;
export function updateComment(
  ctx: Ctx,
  id: string,
  input: string | CommentUpdatePatch,
  opts: { expected?: CommentUpdateExpected } = {},
): TaskComment {
  const body = typeof input === "string" ? input : input.body;
  const expected = typeof input === "string" ? opts.expected : input.expected;
  return tx(ctx, () => {
    const before = ctx.db
      .select()
      .from(C)
      .where(and(eq(C.id, id), isNull(C.deletedAt)))
      .get();
    if (!before) throw new ServiceError("not_found", "Comment not found");
    const actorIsOwner = isOwnerActor(ctx.actor);
    const commentByOwner = !before.authorLabel || isOwnerActor(before.authorLabel);
    const mayEdit = actorIsOwner ? commentByOwner : before.authorLabel === ctx.actor;
    if (!mayEdit) {
      throw new ServiceError("forbidden", "You can only edit your own comments.");
    }
    const text = body.trim();
    if (!text) throw new ServiceError("invalid", "Write a comment first");
    if (expected && before.body !== expected.body && before.body !== text) {
      throw new ServiceError("stale_write", "Comment text changed since you started editing", {
        comment: before,
      });
    }
    ctx.db.update(C).set({ body: text, updatedAt: ctx.now().toISOString() }).where(eq(C.id, id)).run();
    if (before.body !== text) syncMentions(ctx, before.taskId, id, text);
    const after = ctx.db.select().from(C).where(eq(C.id, id)).get();
    if (!after) throw new ServiceError("not_found", "Comment not found");
    const task = ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, after.taskId))
      .get();
    const boardId = task?.boardId ?? null;
    emitChange(ctx, { entity: "comment", id, boardId, action: "updated" });
    logActivity(ctx, {
      taskId: after.taskId,
      boardId,
      action: "task_comment.updated",
      details: { commentId: id, changes: diff(before, after) },
    });
    return withMentions(ctx, after);
  });
}

export function deleteComment(ctx: Ctx, id: string): boolean {
  return tx(ctx, () => {
    const comment = ctx.db
      .select()
      .from(C)
      .where(and(eq(C.id, id), isNull(C.deletedAt)))
      .get();
    if (!comment) throw new ServiceError("not_found", "Comment not found");
    const deleted = softDelete(ctx, "comment", id);
    if (deleted) reopenQuestionsAnsweredBy(ctx, comment);
    const task = ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, comment.taskId))
      .get();
    logActivity(ctx, {
      taskId: comment.taskId,
      boardId: task?.boardId ?? null,
      action: "task_comment.deleted",
      details: { commentId: id, body: comment.body },
    });
    for (const target of ctx.db
      .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
      .from(schema.taskMentions)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskMentions.targetTaskId))
      .where(eq(schema.taskMentions.sourceCommentId, id))
      .all()) {
      emitChange(ctx, { entity: "task", id: target.id, boardId: target.boardId, action: "updated" });
    }
    return deleted;
  });
}

export function restoreComment(ctx: Ctx, id: string) {
  return restoreBatch(ctx, batchIdOf("comment", id));
}
