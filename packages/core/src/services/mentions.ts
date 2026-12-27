import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { parseTaskIdentifier, taskIdentifierOf } from "../identifiers";
import { findMentions, type MentionMatch } from "../mentions";
import { logActivity } from "./activity";
import { chunks } from "./util";

const M = schema.taskMentions;
const A = schema.tasks;
const B = schema.boards;
const C = schema.taskComments;
const ACT = schema.taskActivity;

export const MAX_MENTIONS_PER_TEXT = 50;

export type TaskMentionRef = {
  /** The identifier as written in the source text, without `@`. */
  text: string;
  /** Current target task id. */
  id: string;
  /** Target's current identifier (can differ from `text` after a move). */
  identifier: string;
  title: string | null;
  status: "open" | "done";
  stageId: string | null;
  boardId: string;
  /** True while the target task is in the trash. */
  deleted: boolean;
};

export type MentionedInRef = {
  task: {
    id: string;
    identifier: string;
    title: string | null;
    status: "open" | "done";
    boardId: string;
    deleted: boolean;
  };
  kind: "comment" | "description";
  commentId: string | null;
  text: string;
  at: string;
  actor: string | null;
  /** True when the source task or source comment is in the trash. */
  deleted: boolean;
};

function canonicalId(text: string): string {
  const parsed = parseTaskIdentifier(text);
  return parsed ? taskIdentifierOf(parsed.key, parsed.number) : text.trim().toUpperCase();
}

type MentionRow = typeof M.$inferSelect;

function sourceRows(ctx: Ctx, sourceTaskId: string, sourceCommentId: string | null): MentionRow[] {
  return ctx.db
    .select()
    .from(M)
    .where(
      and(
        eq(M.sourceTaskId, sourceTaskId),
        sourceCommentId === null ? isNull(M.sourceCommentId) : eq(M.sourceCommentId, sourceCommentId),
      ),
    )
    .orderBy(asc(M.createdAt), sql`task_mentions.rowid asc`)
    .all();
}

type ResolvedTarget = { id: string; boardId: string };

/** Resolves new identifiers to live tasks in batches, excluding the source task itself. */
function resolveTargets(
  ctx: Ctx,
  sourceTaskId: string,
  matches: MentionMatch[],
): Map<string, ResolvedTarget> {
  const out = new Map<string, ResolvedTarget>();
  const wanted = new Map<string, { key: string; number: number }>();
  for (const match of matches) {
    if (!wanted.has(match.identifier)) {
      wanted.set(match.identifier, { key: match.key, number: match.number });
    }
  }
  if (!wanted.size) return out;
  const keys = [...new Set([...wanted.values()].map((item) => item.key))];
  const keyBoard = new Map<string, string>();
  for (const chunk of chunks(keys)) {
    for (const board of ctx.db
      .select({ id: B.id, key: B.key })
      .from(B)
      .where(
        sql`upper(${B.key}) in (${sql.join(
          chunk.map((key) => sql`${key}`),
          sql`, `,
        )})`,
      )
      .all()) {
      keyBoard.set(board.key.toUpperCase(), board.id);
    }
    for (const retired of ctx.db
      .select({ key: schema.retiredBoardKeys.key, boardId: schema.retiredBoardKeys.boardId })
      .from(schema.retiredBoardKeys)
      .where(
        sql`upper(${schema.retiredBoardKeys.key}) in (${sql.join(
          chunk.map((key) => sql`${key}`),
          sql`, `,
        )})`,
      )
      .all()) {
      const key = retired.key.toUpperCase();
      if (!keyBoard.has(key)) keyBoard.set(key, retired.boardId);
    }
  }
  const pairs: { identifier: string; boardId: string; number: number }[] = [];
  for (const [identifier, item] of wanted) {
    const boardId = keyBoard.get(item.key);
    if (boardId) pairs.push({ identifier, boardId, number: item.number });
  }
  if (!pairs.length) return out;
  const boardIds = [...new Set(pairs.map((pair) => pair.boardId))];
  const numbers = [...new Set(pairs.map((pair) => pair.number))];
  const tasksByPair = new Map<string, ResolvedTarget>();
  for (const chunk of chunks(boardIds)) {
    for (const row of ctx.db
      .select({ id: A.id, boardId: A.boardId, number: A.number })
      .from(A)
      .where(and(isNull(A.deletedAt), inArray(A.boardId, chunk), inArray(A.number, numbers)))
      .all()) {
      tasksByPair.set(`${row.boardId}:${row.number}`, { id: row.id, boardId: row.boardId });
    }
  }
  const oldByPair = new Map<string, ResolvedTarget>();
  const missing = pairs.filter((pair) => !tasksByPair.has(`${pair.boardId}:${pair.number}`));
  if (missing.length) {
    const O = schema.taskOldIdentifiers;
    for (const chunk of chunks(boardIds)) {
      for (const row of ctx.db
        .select({
          boardId: O.boardId,
          number: O.number,
          id: O.taskId,
          taskBoardId: A.boardId,
        })
        .from(O)
        .innerJoin(A, eq(A.id, O.taskId))
        .where(and(isNull(A.deletedAt), inArray(O.boardId, chunk), inArray(O.number, numbers)))
        .all()) {
        oldByPair.set(`${row.boardId}:${row.number}`, { id: row.id, boardId: row.taskBoardId });
      }
    }
  }
  for (const pair of pairs) {
    const key = `${pair.boardId}:${pair.number}`;
    const target = tasksByPair.get(key) ?? oldByPair.get(key);
    if (target && target.id !== sourceTaskId) out.set(pair.identifier, target);
  }
  return out;
}

type MentionActivity = {
  id: string;
  taskId: string;
  at: string;
  action: string;
  actor: string | null;
  details: Record<string, unknown> | null;
};

function loadMentionActivities(
  ctx: Ctx,
  sourceTaskId: string,
  sourceCommentId: string | null,
  targetIds: string[],
): Map<string, MentionActivity> {
  const out = new Map<string, MentionActivity>();
  if (!targetIds.length) return out;
  for (const chunk of chunks([...new Set(targetIds)])) {
    const rows = ctx.db
      .select({
        id: ACT.id,
        taskId: ACT.taskId,
        at: ACT.at,
        action: ACT.action,
        actor: ACT.actor,
        details: ACT.details,
      })
      .from(ACT)
      .where(and(inArray(ACT.taskId, chunk), eq(ACT.action, "task.mentioned")))
      .all();
    for (const row of rows) {
      if (!row.taskId || !row.details) continue;
      if (row.details.sourceTaskId !== sourceTaskId) continue;
      const commentId = typeof row.details.commentId === "string" ? row.details.commentId : null;
      if (commentId !== sourceCommentId) continue;
      out.set(row.taskId, row as MentionActivity);
    }
  }
  return out;
}

export type SyncMentionOptions = {
  /** False for the one-time index of existing texts, which writes no timeline entries. */
  timeline?: boolean;
  actor?: string | null;
  createdAt?: string;
};

/**
 * Brings `task_mentions` in step with one saved text (a task's notes or one comment) inside the
 * caller's transaction. Existing id texts keep their target even after the target moved away; only
 * the first `MAX_MENTIONS_PER_TEXT` distinct targets stay linked.
 */
export function syncMentions(
  ctx: Ctx,
  sourceTaskId: string,
  sourceCommentId: string | null,
  text: string | null,
  opts: SyncMentionOptions = {},
): void {
  const timeline = opts.timeline !== false;
  const existing = sourceRows(ctx, sourceTaskId, sourceCommentId);
  const existingByTarget = new Map<string, MentionRow>();
  const existingByCanonical = new Map<string, string>();
  for (const row of existing) {
    if (!existingByTarget.has(row.targetTaskId)) existingByTarget.set(row.targetTaskId, row);
    const canonical = canonicalId(row.text);
    if (!existingByCanonical.has(canonical)) existingByCanonical.set(canonical, row.targetTaskId);
  }

  const matches = findMentions(text ?? "");
  const unresolved: MentionMatch[] = [];
  for (const match of matches) {
    if (!existingByCanonical.has(match.identifier)) unresolved.push(match);
  }
  const resolved = resolveTargets(ctx, sourceTaskId, unresolved);

  const desired = new Map<string, { text: string }>();
  for (const match of matches) {
    if (desired.size >= MAX_MENTIONS_PER_TEXT) break;
    let targetId = existingByCanonical.get(match.identifier);
    if (!targetId) targetId = resolved.get(match.identifier)?.id;
    if (!targetId || targetId === sourceTaskId) continue;
    if (desired.has(targetId)) continue;
    desired.set(targetId, { text: match.text });
  }

  const added: string[] = [];
  const removed: MentionRow[] = [];
  const nowIso = opts.createdAt ?? ctx.now().toISOString();
  const actor = opts.actor !== undefined ? opts.actor : timeline ? ctx.actor : null;
  const toInsert: (typeof M.$inferInsert)[] = [];

  for (const [targetId, item] of desired) {
    const row = existingByTarget.get(targetId);
    if (row) {
      if (row.text !== item.text) {
        ctx.db.update(M).set({ text: item.text }).where(eq(M.id, row.id)).run();
      }
      existingByTarget.delete(targetId);
    } else {
      toInsert.push({
        id: randomUUID(),
        sourceTaskId,
        sourceCommentId,
        targetTaskId: targetId,
        text: item.text,
        actor,
        createdAt: nowIso,
      });
      added.push(targetId);
    }
  }
  for (const row of existingByTarget.values()) removed.push(row);
  if (removed.length) {
    ctx.db
      .delete(M)
      .where(
        inArray(
          M.id,
          removed.map((row) => row.id),
        ),
      )
      .run();
  }
  if (toInsert.length) {
    for (const chunk of chunks(toInsert)) {
      ctx.db.insert(M).values(chunk).run();
    }
  }

  if (!timeline || (!added.length && !removed.length)) return;

  const unionTargets = [
    ...new Set([
      ...existing.map((row) => row.targetTaskId),
      ...desired.keys(),
      ...added,
      ...removed.map((row) => row.targetTaskId),
    ]),
  ];
  const activities = loadMentionActivities(ctx, sourceTaskId, sourceCommentId, unionTargets);

  for (const row of removed) {
    const activity = activities.get(row.targetTaskId);
    if (!activity) continue;
    const boardId =
      ctx.db.select({ boardId: A.boardId }).from(A).where(eq(A.id, row.targetTaskId)).get()?.boardId ?? null;
    emitChange(ctx, {
      entity: "task",
      id: row.targetTaskId,
      boardId,
      action: "updated",
    });
  }

  if (added.length) {
    const source = ctx.db
      .select({
        id: A.id,
        title: A.title,
        number: A.number,
        boardId: A.boardId,
        key: B.key,
      })
      .from(A)
      .innerJoin(B, eq(B.id, A.boardId))
      .where(eq(A.id, sourceTaskId))
      .get();
    const sourceIdentifier = source ? taskIdentifierOf(source.key, source.number) : null;
    const targets = new Map<string, { boardId: string; title: string | null }>();
    for (const chunk of chunks(added)) {
      for (const row of ctx.db
        .select({ id: A.id, boardId: A.boardId, title: A.title })
        .from(A)
        .where(inArray(A.id, chunk))
        .all()) {
        targets.set(row.id, row);
      }
    }
    const textByTarget = new Map<string, string>();
    for (const [targetId, item] of desired) textByTarget.set(targetId, item.text);
    for (const targetId of added) {
      if (activities.has(targetId)) continue;
      const target = targets.get(targetId);
      if (!target) continue;
      const written = textByTarget.get(targetId) ?? targetId;
      logActivity(ctx, {
        taskId: targetId,
        boardId: target.boardId,
        action: "task.mentioned",
        actor: ctx.actor,
        details: {
          sourceTaskId,
          sourceKind: sourceCommentId === null ? "description" : "comment",
          commentId: sourceCommentId,
          text: written,
          sourceIdentifier,
          sourceTitle: source?.title ?? null,
        },
      });
      emitChange(ctx, {
        entity: "task",
        id: targetId,
        boardId: target.boardId,
        action: "updated",
      });
    }
  }
}

type MentionRefRow = {
  sourceTaskId: string;
  sourceCommentId: string | null;
  text: string;
  id: string;
  number: number;
  title: string | null;
  status: string;
  stageId: string | null;
  boardId: string;
  deletedAt: string | null;
  key: string;
};

function toMentionRef(row: MentionRefRow): TaskMentionRef {
  return {
    text: row.text,
    id: row.id,
    identifier: taskIdentifierOf(row.key, row.number),
    title: row.title,
    status: row.status === "done" ? "done" : "open",
    stageId: row.stageId,
    boardId: row.boardId,
    deleted: Boolean(row.deletedAt),
  };
}

function loadMentionRefs(ctx: Ctx, column: "task" | "comment", ids: string[]): Map<string, TaskMentionRef[]> {
  const out = new Map<string, TaskMentionRef[]>();
  for (const chunk of chunks([...new Set(ids)])) {
    if (!chunk.length) continue;
    const rows = ctx.db
      .select({
        sourceTaskId: M.sourceTaskId,
        sourceCommentId: M.sourceCommentId,
        text: M.text,
        id: A.id,
        number: A.number,
        title: A.title,
        status: A.status,
        stageId: A.stageId,
        boardId: A.boardId,
        deletedAt: A.deletedAt,
        key: B.key,
      })
      .from(M)
      .innerJoin(A, eq(A.id, M.targetTaskId))
      .innerJoin(B, eq(B.id, A.boardId))
      .where(
        and(
          inArray(column === "task" ? M.sourceTaskId : M.sourceCommentId, chunk),
          column === "task" ? isNull(M.sourceCommentId) : sql`${M.sourceCommentId} is not null`,
        ),
      )
      .orderBy(asc(M.createdAt), sql`task_mentions.rowid asc`)
      .all();
    for (const row of rows) {
      const key = column === "task" ? row.sourceTaskId : (row.sourceCommentId ?? "");
      if (!key) continue;
      const list = out.get(key);
      if (list) list.push(toMentionRef(row));
      else out.set(key, [toMentionRef(row)]);
    }
  }
  return out;
}

/** Mentions in live or trashed task notes, keyed by source task id (description mentions only). */
export function loadTaskMentions(ctx: Ctx, taskIds: string[]): Map<string, TaskMentionRef[]> {
  return loadMentionRefs(ctx, "task", taskIds);
}

/** Mentions in comments, keyed by comment id. */
export function loadCommentMentions(ctx: Ctx, commentIds: string[]): Map<string, TaskMentionRef[]> {
  return loadMentionRefs(ctx, "comment", commentIds);
}

/** Copy a task's description mentions to its duplicate without writing timeline entries. */
export function copyTaskMentions(
  ctx: Ctx,
  fromTaskId: string,
  toTaskId: string,
  actor: string | null,
  createdAt: string,
): void {
  const rows = ctx.db
    .select()
    .from(M)
    .where(and(eq(M.sourceTaskId, fromTaskId), isNull(M.sourceCommentId)))
    .all();
  if (!rows.length) return;
  ctx.db
    .insert(M)
    .values(
      rows.slice(0, MAX_MENTIONS_PER_TEXT).map((row) => ({
        id: randomUUID(),
        sourceTaskId: toTaskId,
        sourceCommentId: null,
        targetTaskId: row.targetTaskId,
        text: row.text,
        actor,
        createdAt,
      })),
    )
    .run();
}

/** Task references mentioning `targetTaskId`, newest first, optionally capped; see countMentionedIn. */
export function listMentionedIn(
  ctx: Ctx,
  targetTaskId: string,
  opts: { limit?: number } = {},
): MentionedInRef[] {
  const query = ctx.db
    .select({
      sourceTaskId: M.sourceTaskId,
      sourceCommentId: M.sourceCommentId,
      text: M.text,
      at: M.createdAt,
      actor: M.actor,
      taskId: A.id,
      number: A.number,
      title: A.title,
      status: A.status,
      boardId: A.boardId,
      taskDeletedAt: A.deletedAt,
      key: B.key,
      commentId: C.id,
      commentDeletedAt: C.deletedAt,
    })
    .from(M)
    .innerJoin(A, eq(A.id, M.sourceTaskId))
    .innerJoin(B, eq(B.id, A.boardId))
    .leftJoin(C, eq(C.id, M.sourceCommentId))
    .where(eq(M.targetTaskId, targetTaskId))
    .orderBy(sql`task_mentions.rowid desc`);
  const rows =
    opts.limit === undefined ? query.all() : query.limit(Math.max(0, Math.floor(opts.limit))).all();
  return rows.map((row) => {
    const isComment = row.sourceCommentId !== null;
    const commentDeleted = isComment && (!row.commentId || Boolean(row.commentDeletedAt));
    return {
      task: {
        id: row.taskId,
        identifier: taskIdentifierOf(row.key, row.number),
        title: row.title,
        status: row.status === "done" ? "done" : "open",
        boardId: row.boardId,
        deleted: Boolean(row.taskDeletedAt),
      },
      kind: isComment ? "comment" : "description",
      commentId: row.sourceCommentId,
      text: row.text,
      at: row.at,
      actor: row.actor,
      deleted: Boolean(row.taskDeletedAt) || commentDeleted,
    };
  });
}

/** Total number of task references mentioning `targetTaskId`, including trashed sources. */
export function countMentionedIn(ctx: Ctx, targetTaskId: string): number {
  return (
    ctx.db.select({ n: sql<number>`count(*)` }).from(M).where(eq(M.targetTaskId, targetTaskId)).get()?.n ?? 0
  );
}

type IndexState = typeof schema.mentionIndexState.$inferSelect;

function ensureStateRow(ctx: Ctx): IndexState {
  const existing = ctx.db
    .select()
    .from(schema.mentionIndexState)
    .where(eq(schema.mentionIndexState.id, 1))
    .get();
  if (existing) return existing;
  ctx.db.insert(schema.mentionIndexState).values({ id: 1 }).run();
  const inserted = ctx.db
    .select()
    .from(schema.mentionIndexState)
    .where(eq(schema.mentionIndexState.id, 1))
    .get();
  if (!inserted) throw new Error("mention index state missing");
  return inserted;
}

function maxRowid(ctx: Ctx, table: "tasks" | "task_comments"): number {
  const row =
    table === "tasks"
      ? ctx.db.get<{ n: number }>(sql`select coalesce(max(rowid), 0) as n from tasks`)
      : ctx.db.get<{ n: number }>(sql`select coalesce(max(rowid), 0) as n from task_comments`);
  return Number(row?.n ?? 0);
}

function isIndexDone(ctx: Ctx): boolean {
  return Boolean(
    ctx.db
      .select({ done: schema.mentionIndexState.done })
      .from(schema.mentionIndexState)
      .where(eq(schema.mentionIndexState.id, 1))
      .get()?.done,
  );
}

/**
 * One bounded synchronous chunk of the one-time index of existing notes and comments. Returns true
 * when there is still more work. Writes no timeline entries.
 */
export function indexExistingMentionsBatch(
  ctx: Ctx,
  opts: { batchSize?: number } = {},
): { more: boolean; done: boolean; tasks: number; comments: number } {
  const batchSize = Math.max(1, Math.floor(opts.batchSize ?? 100));
  return tx(ctx, () => {
    if (isIndexDone(ctx)) return { more: false, done: true, tasks: 0, comments: 0 };
    let state = ensureStateRow(ctx);
    if (state.maxTaskRowid === null || state.maxCommentRowid === null) {
      state = {
        ...state,
        maxTaskRowid: maxRowid(ctx, "tasks"),
        maxCommentRowid: maxRowid(ctx, "task_comments"),
      };
      ctx.db
        .update(schema.mentionIndexState)
        .set({ maxTaskRowid: state.maxTaskRowid, maxCommentRowid: state.maxCommentRowid })
        .where(eq(schema.mentionIndexState.id, 1))
        .run();
    }
    let tasks = 0;
    let comments = 0;
    const taskRows = ctx.db
      .select({
        id: A.id,
        notes: A.notes,
        createdBy: A.createdBy,
        createdAt: A.createdAt,
      })
      .from(A)
      .where(
        and(
          sql`rowid <= ${state.maxTaskRowid ?? 0}`,
          sql`${A.id} > ${state.taskCursor}`,
          sql`${A.notes} is not null`,
          sql`${A.notes} like '%@%'`,
        ),
      )
      .orderBy(asc(A.id))
      .limit(batchSize)
      .all();
    for (const row of taskRows) {
      syncMentions(ctx, row.id, null, row.notes, {
        timeline: false,
        actor: row.createdBy ?? null,
        createdAt: row.createdAt,
      });
      tasks += 1;
    }
    let taskCursor = state.taskCursor;
    const lastTask = taskRows[taskRows.length - 1];
    if (lastTask) taskCursor = lastTask.id;
    const tasksComplete = taskRows.length < batchSize;

    let commentCursor = state.commentCursor;
    if (tasksComplete) {
      const commentRows = ctx.db
        .select({
          id: C.id,
          taskId: C.taskId,
          body: C.body,
          authorLabel: C.authorLabel,
          createdAt: C.createdAt,
        })
        .from(C)
        .where(
          and(
            sql`rowid <= ${state.maxCommentRowid ?? 0}`,
            sql`${C.id} > ${state.commentCursor}`,
            sql`${C.body} like '%@%'`,
          ),
        )
        .orderBy(asc(C.id))
        .limit(batchSize)
        .all();
      for (const row of commentRows) {
        syncMentions(ctx, row.taskId, row.id, row.body, {
          timeline: false,
          actor: row.authorLabel ?? null,
          createdAt: row.createdAt,
        });
        comments += 1;
      }
      const lastComment = commentRows[commentRows.length - 1];
      if (lastComment) commentCursor = lastComment.id;
      const commentsComplete = commentRows.length < batchSize;
      const done = tasksComplete && commentsComplete;
      ctx.db
        .update(schema.mentionIndexState)
        .set({ taskCursor, commentCursor, done })
        .where(eq(schema.mentionIndexState.id, 1))
        .run();
      return { more: !done, done, tasks, comments };
    }
    ctx.db
      .update(schema.mentionIndexState)
      .set({ taskCursor, commentCursor })
      .where(eq(schema.mentionIndexState.id, 1))
      .run();
    return { more: true, done: false, tasks, comments };
  });
}

/** Runs the existing-text index in batches, yielding between them; returns total rows indexed. */
export async function indexExistingMentions(
  ctx: Ctx,
  opts: { batchSize?: number; yieldFn?: () => Promise<void> } = {},
): Promise<{ tasks: number; comments: number }> {
  if (isIndexDone(ctx)) return { tasks: 0, comments: 0 };
  let tasks = 0;
  let comments = 0;
  while (true) {
    const step = indexExistingMentionsBatch(ctx, opts);
    tasks += step.tasks;
    comments += step.comments;
    if (!step.more) break;
    if (opts.yieldFn) await opts.yieldFn();
    else await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { tasks, comments };
}

/** Starts the one-time existing-text index in the background, yielding between batches. */
export function startMentionIndexing(
  db: Db,
  opts: { batchSize?: number; onError?: (message: string, err: unknown) => void } = {},
): Promise<void> {
  const ctx: Ctx = { db, actor: "system", now: () => new Date(), tz: "UTC" };
  return new Promise<void>((resolve) => {
    setImmediate(() => {
      void indexExistingMentions(ctx, opts)
        .then(() => resolve())
        .catch((err) => {
          if (opts.onError) opts.onError("[mentions] existing text index failed", err);
          else console.error("[mentions] existing text index failed", err);
          resolve();
        });
    });
  });
}
