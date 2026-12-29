import * as schema from "@taskboard/database/schema";
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type Ctx, emitChange } from "../ctx";
import { chunks } from "./util";

const C = schema.taskComments;

/**
 * The one recipient of a question: an enabled assignee, else an enabled author (the agent's owner),
 * else the installation owner. Shared by Home, the sidebar count and the needsYou filter.
 */
export function questionRecipientSql(
  authorUserId: AnyPgColumn | SQL,
  assigneeId: AnyPgColumn | SQL,
): SQL<string | null> {
  return sql<string | null>`coalesce(
    (select a.id from users a where a.id = ${assigneeId} and a.disabled_at is null),
    (select a.id from users a where a.id = ${authorUserId} and a.disabled_at is null),
    (select a.id from users a where a.role = 'owner')
  )`;
}

/** The recipient of an open question, with the comment and task in scope as `qc` and `t`. */
function questionRecipientForTaskSql(
  commentAlias = "task_comments",
  taskAlias = "tasks",
): SQL<string | null> {
  const c = sql.raw(commentAlias);
  const t = sql.raw(taskAlias);
  return questionRecipientSql(sql`${c}.author_user_id`, sql`${t}.assignee_id`);
}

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

/** Correlated predicate for a task having at least one open question, optionally for one person. */
export function hasOpenQuestionSql(taskId: SQL | AnyPgColumn, recipient?: string | null): SQL {
  const forUser = recipient ? sql` and ${questionRecipientForTaskSql("qc", "t")} = ${recipient}` : sql``;
  return sql`exists (select 1 from task_comments qc join tasks t on t.id = qc.task_id join boards b on b.id = t.board_id where qc.task_id = ${taskId} and qc.needs_answer and qc.answered_at is null and qc.dismissed_at is null and qc.deleted_at is null and t.deleted_at is null and b.archived_at is null${forUser})`;
}

type QuestionCommentRow = typeof C.$inferSelect;
export type QuestionRow = Omit<QuestionCommentRow, "seq" | "workspaceId">;

function questionFields(row: QuestionCommentRow): QuestionRow {
  const { seq: _seq, workspaceId: _workspaceId, ...comment } = row;
  return comment;
}

/** All open question comments, oldest first, optionally limited to a set of tasks or one person. */
export async function listOpenQuestions(
  ctx: Ctx,
  taskIds?: string[],
  opts: { recipient?: string | null } = {},
): Promise<QuestionRow[]> {
  const recipientFilter = opts.recipient
    ? sql`${questionRecipientSql(
        C.authorUserId,
        sql`(select t.assignee_id from tasks t where t.id = ${C.taskId})`,
      )} = ${opts.recipient}`
    : undefined;
  const whereFor = (extra?: SQL) => and(openQuestionWhere(), recipientFilter, extra);
  if (taskIds) {
    const unique = [...new Set(taskIds)];
    if (!unique.length) return [];
    const out: QuestionRow[] = [];
    for (const chunk of chunks(unique)) {
      out.push(
        ...(
          await ctx.db
            .select()
            .from(C)
            .where(whereFor(inArray(C.taskId, chunk)))
            .orderBy(asc(C.createdAt), asc(C.seq))
        ).map(questionFields),
      );
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return (await ctx.db.select().from(C).where(whereFor()).orderBy(asc(C.createdAt), asc(C.seq))).map(
    questionFields,
  );
}

/** Task ids that have at least one open question for the viewer (any open question for agents). */
export async function openQuestionTaskIds(
  ctx: Ctx,
  taskIds?: string[],
  opts: { recipientOnly?: boolean } = {},
): Promise<Set<string>> {
  if (opts.recipientOnly && ctx.userId === null) return new Set();
  const humanRecipient = isHumanActor(ctx.actor) && ctx.userId !== null ? ctx.userId : null;
  const recipient = opts.recipientOnly ? ctx.userId : humanRecipient;
  const rows = await listOpenQuestions(ctx, taskIds, { recipient });
  return new Set(rows.map((row) => row.taskId));
}

export function isHumanActor(actor: string): boolean {
  return !actor.startsWith("token:");
}

function questionActorFilterSql(alias: string, actor: string, userId: string | null): SQL {
  const q = sql.raw(alias);
  return actor.startsWith("token:")
    ? sql`${q}.author_label = ${actor} and ${q}.author_user_id = ${userId}`
    : sql`left(${q}.author_label, 6) = 'token:'`;
}

function openQuestionCommentSql(alias: string): SQL {
  const c = sql.raw(alias);
  return sql`${c}.needs_answer and ${c}.answered_at is null and ${c}.dismissed_at is null and ${c}.deleted_at is null`;
}

function newerCommentSql(later: string, earlier: string): SQL {
  const l = sql.raw(later);
  const e = sql.raw(earlier);
  return sql`(${l}.created_at > ${e}.created_at or (${l}.created_at = ${e}.created_at and ${l}.seq > ${e}.seq))`;
}

/**
 * The shared answer rule: a live owner comment newer than a question by `actor` that is not itself
 * an open question, with no later comment from that question's author.
 */
function answerCommentSql(replyAlias: string, actor: string, userId: string | null): SQL {
  const r = sql.raw(replyAlias);
  return sql`${r}.deleted_at is null
    and coalesce(left(${r}.author_label, 6), '') <> 'token:'
    and not (${openQuestionCommentSql(replyAlias)})
    and exists (select 1 from task_comments q
      where q.task_id = ${r}.task_id
        and ${questionActorFilterSql("q", actor, userId)}
        and q.needs_answer
        and q.deleted_at is null
        and q.dismissed_at is null
        and ${newerCommentSql(replyAlias, "q")}
        and not exists (select 1 from task_comments a
          where a.task_id = q.task_id
            and a.deleted_at is null
            and a.author_label = q.author_label
            and a.author_user_id = q.author_user_id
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
export async function agentQuestionDigests(
  ctx: Ctx,
  taskIds: string[],
  actor: string,
  userId: string | null,
): Promise<Map<string, AgentQuestionDigest>> {
  const unique = [...new Set(taskIds)];
  const out = new Map<string, AgentQuestionDigest>();
  for (const id of unique) out.set(id, { openQuestions: [], answers: [] });
  if (!unique.length) return out;
  const liveComments: QuestionRow[] = [];
  const answers: QuestionRow[] = [];
  for (const chunk of chunks(unique)) {
    liveComments.push(
      ...(
        await ctx.db
          .select()
          .from(C)
          .where(and(inArray(C.taskId, chunk), isNull(C.deletedAt)))
          .orderBy(asc(C.createdAt), asc(C.seq))
      ).map(questionFields),
    );
    answers.push(
      ...(
        await ctx.db
          .select()
          .from(C)
          .where(and(inArray(C.taskId, chunk), sql`${answerCommentSql("task_comments", actor, userId)}`))
          .orderBy(asc(C.createdAt), asc(C.seq))
      ).map(questionFields),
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
export function answeredQuestionSql(taskId: SQL | AnyPgColumn, actor: string, userId: string | null): SQL {
  return sql`exists (select 1 from tasks t join boards b on b.id = t.board_id
    where t.id = ${taskId} and t.deleted_at is null and b.archived_at is null
      and exists (select 1 from task_comments r
        where r.task_id = t.id
          and ${answerCommentSql("r", actor, userId)}))`;
}

/** Closes every open question on a task, except an optional comment id (the new comment itself). */
export async function answerOpenQuestions(
  ctx: Ctx,
  taskId: string,
  at: string,
  exceptId?: string,
): Promise<number> {
  const where = exceptId
    ? and(openQuestionWhere(), eq(C.taskId, taskId), sql`${C.id} <> ${exceptId}`)
    : and(openQuestionWhere(), eq(C.taskId, taskId));
  const result = await ctx.db.update(C).set({ answeredAt: at }).where(where);
  return result.rowCount ?? 0;
}

/** The first live owner reply after a question that is not itself an open question. */
async function ownerReplyAfter(ctx: Ctx, question: QuestionRow): Promise<QuestionRow | undefined> {
  const [row] = await ctx.db
    .select()
    .from(C)
    .where(
      and(
        eq(C.taskId, question.taskId),
        isNull(C.deletedAt),
        sql`coalesce(left(${C.authorLabel}, 6), '') <> 'token:'`,
        sql`not (${C.needsAnswer} and ${C.answeredAt} is null and ${C.dismissedAt} is null)`,
        sql`(${C.createdAt} > ${question.createdAt}::timestamptz or (${C.createdAt} = ${question.createdAt}::timestamptz and ${C.seq} > (select tc.seq from task_comments tc where tc.id = ${question.id})))`,
      ),
    )
    .orderBy(asc(C.createdAt), asc(C.seq))
    .limit(1);
  return row ? questionFields(row) : undefined;
}

async function setQuestionAnsweredAt(
  ctx: Ctx,
  question: QuestionRow,
  answeredAt: string | null,
): Promise<boolean> {
  if (question.answeredAt === answeredAt) return false;
  await ctx.db.update(C).set({ answeredAt }).where(eq(C.id, question.id));
  const [task] = await ctx.db
    .select({ boardId: schema.tasks.boardId })
    .from(schema.tasks)
    .where(eq(schema.tasks.id, question.taskId))
    .limit(1);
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
export async function reopenQuestionsAnsweredBy(
  ctx: Ctx,
  comment: Pick<QuestionRow, "taskId" | "createdAt" | "authorLabel" | "authorUserId">,
): Promise<number> {
  if (!isHumanActor(comment.authorLabel ?? "")) return 0;
  const questions = await ctx.db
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
    );
  let changed = 0;
  for (const question of questions) {
    const reply = await ownerReplyAfter(ctx, question);
    if (await setQuestionAnsweredAt(ctx, question, reply?.createdAt ?? null)) changed += 1;
  }
  return changed;
}

/** Closes older open questions again when an owner comment that answered them is restored. */
export async function closeQuestionsAnsweredBy(
  ctx: Ctx,
  comment: Pick<QuestionRow, "id" | "taskId" | "createdAt" | "authorLabel" | "authorUserId" | "needsAnswer">,
): Promise<number> {
  if (!isHumanActor(comment.authorLabel ?? "") || comment.needsAnswer) return 0;
  const questions = await ctx.db
    .select()
    .from(C)
    .where(
      and(
        eq(C.taskId, comment.taskId),
        eq(C.needsAnswer, true),
        isNull(C.answeredAt),
        isNull(C.dismissedAt),
        isNull(C.deletedAt),
        sql`(${C.createdAt} < ${comment.createdAt}::timestamptz or (${C.createdAt} = ${comment.createdAt}::timestamptz and ${C.seq} < (select tc.seq from task_comments tc where tc.id = ${comment.id})))`,
      ),
    );
  let changed = 0;
  for (const question of questions) {
    const reply = await ownerReplyAfter(ctx, question);
    if (reply && (await setQuestionAnsweredAt(ctx, question, reply.createdAt))) changed += 1;
  }
  return changed;
}

/** Newest open question per task waiting on this person, newest question first, with its task row. */
export async function newestOpenQuestionsByTask(
  ctx: Ctx,
): Promise<{ comment: QuestionRow; task: typeof schema.tasks.$inferSelect }[]> {
  if (!ctx.userId) return [];
  const rows = await ctx.db
    .select({ comment: C, task: schema.tasks })
    .from(C)
    .innerJoin(schema.tasks, eq(schema.tasks.id, C.taskId))
    .where(
      and(
        openQuestionWhere(),
        sql`${questionRecipientSql(C.authorUserId, schema.tasks.assigneeId)} = ${ctx.userId}`,
      ),
    )
    .orderBy(desc(C.createdAt), desc(C.seq));
  const seen = new Set<string>();
  const out: { comment: QuestionRow; task: typeof schema.tasks.$inferSelect }[] = [];
  for (const row of rows) {
    if (seen.has(row.task.id)) continue;
    seen.add(row.task.id);
    out.push({ ...row, comment: questionFields(row.comment) });
  }
  return out;
}
