import * as schema from "@taskboard/database/schema";
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { type Ctx, emitChange } from "../ctx";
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

function questionActorFilterSql(alias: string, actor: string): SQL {
  const q = sql.raw(alias);
  return actor.startsWith("token:")
    ? sql`${q}.author_label = ${actor}`
    : sql`substr(${q}.author_label, 1, 6) = 'token:'`;
}

function openQuestionCommentSql(alias: string): SQL {
  const c = sql.raw(alias);
  return sql`${c}.needs_answer = 1 and ${c}.answered_at is null and ${c}.dismissed_at is null and ${c}.deleted_at is null`;
}

function newerCommentSql(later: string, earlier: string): SQL {
  const l = sql.raw(later);
  const e = sql.raw(earlier);
  return sql`(${l}.created_at > ${e}.created_at or (${l}.created_at = ${e}.created_at and ${l}.rowid > ${e}.rowid))`;
}

/**
 * The shared answer rule: a live owner comment newer than a question by `actor` that is not itself
 * an open question, with no later comment from that question's author.
 */
function answerCommentSql(replyAlias: string, actor: string): SQL {
  const r = sql.raw(replyAlias);
  return sql`${r}.deleted_at is null
    and coalesce(substr(${r}.author_label, 1, 6), '') <> 'token:'
    and not (${openQuestionCommentSql(replyAlias)})
    and exists (select 1 from task_comments q
      where q.task_id = ${r}.task_id
        and ${questionActorFilterSql("q", actor)}
        and q.needs_answer = 1
        and q.deleted_at is null
        and q.dismissed_at is null
        and ${newerCommentSql(replyAlias, "q")}
        and not exists (select 1 from task_comments a
          where a.task_id = q.task_id
            and a.deleted_at is null
            and a.author_label = q.author_label
            and ${newerCommentSql("a", replyAlias)}))`;
}

export type AgentQuestionDigest = {
  openQuestions: QuestionRow[];
  answers: QuestionRow[];
};

/**
 * For agent output: every still-open question on the tasks, plus owner replies that satisfy the
 * same rule as the `answered` filter.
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
  const answers: QuestionRow[] = [];
  for (const chunk of chunks(unique)) {
    liveComments.push(
      ...ctx.db
        .select()
        .from(C)
        .where(and(inArray(C.taskId, chunk), isNull(C.deletedAt)))
        .orderBy(asc(C.createdAt), sql`rowid asc`)
        .all(),
    );
    answers.push(
      ...ctx.db
        .select()
        .from(C)
        .where(and(inArray(C.taskId, chunk), sql`${answerCommentSql("task_comments", actor)}`))
        .orderBy(asc(C.createdAt), sql`rowid asc`)
        .all(),
    );
  }
  for (const comment of liveComments) {
    if (!comment.needsAnswer || comment.answeredAt || comment.dismissedAt || comment.deletedAt) continue;
    out.get(comment.taskId)?.openQuestions.push(comment);
  }
  for (const comment of answers) {
    out.get(comment.taskId)?.answers.push(comment);
  }
  return out;
}

/** True when this actor asked a question and there is an owner reply satisfying the shared rule. */
export function answeredQuestionSql(taskId: SQL | AnySQLiteColumn, actor: string): SQL {
  return sql`exists (select 1 from tasks t join boards b on b.id = t.board_id
    where t.id = ${taskId} and t.deleted_at is null and b.archived_at is null
      and exists (select 1 from task_comments r
        where r.task_id = t.id
          and ${answerCommentSql("r", actor)}))`;
}

/** Closes every open question on a task, except an optional comment id (the new comment itself). */
export function answerOpenQuestions(ctx: Ctx, taskId: string, at: string, exceptId?: string): number {
  const where = exceptId
    ? and(openQuestionWhere(), eq(C.taskId, taskId), sql`${C.id} <> ${exceptId}`)
    : and(openQuestionWhere(), eq(C.taskId, taskId));
  return ctx.db.update(C).set({ answeredAt: at }).where(where).run().changes;
}

/** The first live owner reply after a question that is not itself an open question. */
function ownerReplyAfter(ctx: Ctx, question: QuestionRow): QuestionRow | undefined {
  return ctx.db
    .select()
    .from(C)
    .where(
      and(
        eq(C.taskId, question.taskId),
        isNull(C.deletedAt),
        sql`coalesce(substr(${C.authorLabel}, 1, 6), '') <> 'token:'`,
        sql`not (${C.needsAnswer} = 1 and ${C.answeredAt} is null and ${C.dismissedAt} is null)`,
        sql`(${C.createdAt} > ${question.createdAt} or (${C.createdAt} = ${question.createdAt} and rowid > (select rowid from task_comments where id = ${question.id})))`,
      ),
    )
    .orderBy(asc(C.createdAt), sql`rowid asc`)
    .limit(1)
    .get();
}

function setQuestionAnsweredAt(ctx: Ctx, question: QuestionRow, answeredAt: string | null): boolean {
  if (question.answeredAt === answeredAt) return false;
  ctx.db.update(C).set({ answeredAt }).where(eq(C.id, question.id)).run();
  const task = ctx.db
    .select({ boardId: schema.tasks.boardId })
    .from(schema.tasks)
    .where(eq(schema.tasks.id, question.taskId))
    .get();
  emitChange(ctx, {
    entity: "comment",
    id: question.id,
    boardId: task?.boardId ?? null,
    action: "updated",
  });
  return true;
}

/**
 * Reopens questions an owner comment answered when that comment is deleted. A later live owner
 * comment keeps them answered, with its own time.
 */
export function reopenQuestionsAnsweredBy(
  ctx: Ctx,
  comment: Pick<QuestionRow, "taskId" | "createdAt" | "authorLabel">,
): number {
  if (!isOwnerActor(comment.authorLabel ?? "")) return 0;
  const questions = ctx.db
    .select()
    .from(C)
    .where(
      and(
        eq(C.taskId, comment.taskId),
        eq(C.needsAnswer, true),
        eq(C.answeredAt, comment.createdAt),
        isNull(C.dismissedAt),
        isNull(C.deletedAt),
      ),
    )
    .all();
  let changed = 0;
  for (const question of questions) {
    const reply = ownerReplyAfter(ctx, question);
    if (setQuestionAnsweredAt(ctx, question, reply?.createdAt ?? null)) changed += 1;
  }
  return changed;
}

/** Closes older open questions again when an owner comment that answered them is restored. */
export function closeQuestionsAnsweredBy(
  ctx: Ctx,
  comment: Pick<QuestionRow, "id" | "taskId" | "createdAt" | "authorLabel" | "needsAnswer">,
): number {
  if (!isOwnerActor(comment.authorLabel ?? "") || comment.needsAnswer) return 0;
  const questions = ctx.db
    .select()
    .from(C)
    .where(
      and(
        eq(C.taskId, comment.taskId),
        eq(C.needsAnswer, true),
        isNull(C.answeredAt),
        isNull(C.dismissedAt),
        isNull(C.deletedAt),
        sql`(${C.createdAt} < ${comment.createdAt} or (${C.createdAt} = ${comment.createdAt} and rowid < (select rowid from task_comments where id = ${comment.id})))`,
      ),
    )
    .all();
  let changed = 0;
  for (const question of questions) {
    const reply = ownerReplyAfter(ctx, question);
    if (reply && setQuestionAnsweredAt(ctx, question, reply.createdAt)) changed += 1;
  }
  return changed;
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
