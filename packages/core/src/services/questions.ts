import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Ctx } from "../ctx";
import * as schema from "../schema";
import { chunks } from "./util";

const C = schema.taskComments;

/** An open question on a live task whose board is not archived. */
export function openQuestionWhere() {
  return and(
    eq(C.needsAnswer, true),
    isNull(C.answeredAt),
    isNull(C.dismissedAt),
    isNull(C.deletedAt),
    sql`exists (select 1 from tasks t join boards b on b.id = t.board_id where t.id = ${C.taskId} and t.deleted_at is null and b.archived_at is null)`,
  );
}

/** Correlated predicate for a task having at least one open question. */
export function hasOpenQuestionSql(taskId: SQL | AnySQLiteColumn): SQL {
  return sql`exists (select 1 from task_comments qc join tasks t on t.id = qc.task_id join boards b on b.id = t.board_id where qc.task_id = ${taskId} and qc.needs_answer = 1 and qc.answered_at is null and qc.dismissed_at is null and qc.deleted_at is null and t.deleted_at is null and b.archived_at is null)`;
}

export type QuestionRow = typeof C.$inferSelect;

/** All open question comments, oldest first, optionally limited to a set of tasks. */
export function listOpenQuestions(ctx: Ctx, taskIds?: string[]): QuestionRow[] {
  if (taskIds) {
    const unique = [...new Set(taskIds)];
    if (!unique.length) return [];
    const out: QuestionRow[] = [];
    for (const chunk of chunks(unique)) {
      out.push(
        ...ctx.db
          .select()
          .from(C)
          .where(and(openQuestionWhere(), inArray(C.taskId, chunk)))
          .orderBy(asc(C.createdAt), sql`rowid asc`)
          .all(),
      );
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return ctx.db.select().from(C).where(openQuestionWhere()).orderBy(asc(C.createdAt), sql`rowid asc`).all();
}

/** Task ids that have at least one open question. */
export function openQuestionTaskIds(ctx: Ctx, taskIds?: string[]): Set<string> {
  const rows = listOpenQuestions(ctx, taskIds);
  return new Set(rows.map((row) => row.taskId));
}

export function isOwnerActor(actor: string): boolean {
  return !actor.startsWith("token:");
}

export type AgentQuestionDigest = {
  openQuestions: QuestionRow[];
  answers: QuestionRow[];
};

/**
 * For agent output: every still-open question on the tasks, plus owner comments newer than the
 * agent's own last comment on each task (all owner comments when the agent has not commented yet).
 */
export function agentQuestionDigests(
  ctx: Ctx,
  taskIds: string[],
  actor: string,
): Map<string, AgentQuestionDigest> {
  const unique = [...new Set(taskIds)];
  const out = new Map<string, AgentQuestionDigest>();
  for (const id of unique) out.set(id, { openQuestions: [], answers: [] });
  if (!unique.length) return out;
  const liveComments: QuestionRow[] = [];
  for (const chunk of chunks(unique)) {
    liveComments.push(
      ...ctx.db
        .select()
        .from(C)
        .where(and(inArray(C.taskId, chunk), isNull(C.deletedAt)))
        .orderBy(asc(C.createdAt), sql`rowid asc`)
        .all(),
    );
  }
  const byTask = new Map<string, QuestionRow[]>();
  for (const comment of liveComments) {
    const list = byTask.get(comment.taskId);
    if (list) list.push(comment);
    else byTask.set(comment.taskId, [comment]);
  }
  for (const [taskId, comments] of byTask) {
    const digest = out.get(taskId) ?? { openQuestions: [], answers: [] };
    const openIds = new Set<string>();
    for (const comment of comments) {
      if (comment.needsAnswer && !comment.answeredAt && !comment.dismissedAt && !comment.deletedAt) {
        digest.openQuestions.push(comment);
        openIds.add(comment.id);
      }
    }
    let ownLastIndex = -1;
    for (let i = 0; i < comments.length; i++) {
      if (comments[i]?.authorLabel === actor) ownLastIndex = i;
    }
    for (let i = ownLastIndex + 1; i < comments.length; i++) {
      const comment = comments[i];
      if (!comment || openIds.has(comment.id)) continue;
      const author = comment.authorLabel;
      if (author && !isOwnerActor(author)) continue;
      digest.answers.push(comment);
    }
    out.set(taskId, digest);
  }
  return out;
}

/** Closes every open question on a task, except an optional comment id (the new comment itself). */
export function answerOpenQuestions(ctx: Ctx, taskId: string, at: string, exceptId?: string): number {
  const where = exceptId
    ? and(openQuestionWhere(), eq(C.taskId, taskId), sql`${C.id} <> ${exceptId}`)
    : and(openQuestionWhere(), eq(C.taskId, taskId));
  return ctx.db.update(C).set({ answeredAt: at }).where(where).run().changes;
}

/** Newest open question per task, newest question first, with its task row. */
export function newestOpenQuestionsByTask(
  ctx: Ctx,
): { comment: QuestionRow; task: typeof schema.tasks.$inferSelect }[] {
  const rows = ctx.db
    .select({ comment: C, task: schema.tasks })
    .from(C)
    .innerJoin(schema.tasks, eq(schema.tasks.id, C.taskId))
    .where(openQuestionWhere())
    .orderBy(desc(C.createdAt), sql`task_comments.rowid desc`)
    .all();
  const seen = new Set<string>();
  const out: { comment: QuestionRow; task: typeof schema.tasks.$inferSelect }[] = [];
  for (const row of rows) {
    if (seen.has(row.task.id)) continue;
    seen.add(row.task.id);
    out.push(row);
  }
  return out;
}
