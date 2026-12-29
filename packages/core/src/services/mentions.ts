import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange } from "../ctx";
import { parseTaskIdentifier, taskIdentifierOf } from "../identifiers";
import { findMentions, type MentionMatch } from "../mentions";
import type { NewRow } from "../workspaceDb";
import { logActivity } from "./activity";
import { withBoardKeys } from "./taskIdentifiers";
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
  userId: string | null;
  /** True when the source task or source comment is in the trash. */
  deleted: boolean;
};

function canonicalId(text: string): string {
  const parsed = parseTaskIdentifier(text);
  return parsed ? taskIdentifierOf(parsed.key, parsed.number) : text.trim().toUpperCase();
}

type MentionRow = typeof M.$inferSelect;

async function sourceRows(
  ctx: Ctx,
  sourceTaskId: string,
  sourceCommentId: string | null,
): Promise<MentionRow[]> {
  return ctx.ws
    .select()
    .from(M)
    .where(
      and(
        eq(M.sourceTaskId, sourceTaskId),
        sourceCommentId === null ? isNull(M.sourceCommentId) : eq(M.sourceCommentId, sourceCommentId),
      ),
    )
    .orderBy(asc(M.createdAt), asc(M.seq));
}

type ResolvedTarget = { id: string; boardId: string };

/** Resolves new identifiers to live tasks in batches, excluding the source task itself. */
async function resolveTargets(
  ctx: Ctx,
  sourceTaskId: string,
  matches: MentionMatch[],
): Promise<Map<string, ResolvedTarget>> {
  const out = new Map<string, ResolvedTarget>();
  const wanted = new Map<string, { key: string; number: number }>();
  for (const match of matches) {
    if (!wanted.has(match.identifier)) {
      wanted.set(match.identifier, { key: match.key, number: match.number });
    }
  }
  if (!wanted.size) return out;
  const keys = [...new Set([...wanted.values()].map((item) => item.key.toUpperCase()))];
  const keyBoard = new Map<string, string>();
  for (const chunk of chunks(keys)) {
    for (const board of await ctx.ws
      .select({ id: B.id, key: B.key })
      .from(B)
      .where(
        sql`lower(${B.key}) in (${sql.join(
          chunk.map((key) => sql`${key.toLowerCase()}`),
          sql`, `,
        )})`,
      )) {
      keyBoard.set(board.key.toUpperCase(), board.id);
    }
    for (const retired of await ctx.ws
      .select({ key: schema.retiredBoardKeys.key, boardId: schema.retiredBoardKeys.boardId })
      .from(schema.retiredBoardKeys)
      .where(
        sql`${schema.retiredBoardKeys.key} in (${sql.join(
          chunk.map((key) => sql`${key.toUpperCase()}`),
          sql`, `,
        )})`,
      )) {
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
    for (const row of await ctx.ws
      .select({ id: A.id, boardId: A.boardId, number: A.number })
      .from(A)
      .where(and(isNull(A.deletedAt), inArray(A.boardId, chunk), inArray(A.number, numbers)))) {
      tasksByPair.set(`${row.boardId}:${row.number}`, { id: row.id, boardId: row.boardId });
    }
  }
  const oldByPair = new Map<string, ResolvedTarget>();
  const missing = pairs.filter((pair) => !tasksByPair.has(`${pair.boardId}:${pair.number}`));
  if (missing.length) {
    const O = schema.taskOldIdentifiers;
    for (const chunk of chunks(boardIds)) {
      for (const row of await ctx.ws
        .select({
          boardId: O.boardId,
          number: O.number,
          id: O.taskId,
          taskBoardId: A.boardId,
        })
        .from(O)
        .innerJoin(A, eq(A.id, O.taskId))
        .where(and(isNull(A.deletedAt), inArray(O.boardId, chunk), inArray(O.number, numbers)))) {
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
  userId: string | null;
  details: Record<string, unknown> | null;
};

async function loadMentionActivities(
  ctx: Ctx,
  sourceTaskId: string,
  sourceCommentId: string | null,
  targetIds: string[],
): Promise<Map<string, MentionActivity>> {
  const out = new Map<string, MentionActivity>();
  if (!targetIds.length) return out;
  for (const chunk of chunks([...new Set(targetIds)])) {
    const rows = await ctx.ws
      .select({
        id: ACT.id,
        taskId: ACT.taskId,
        at: ACT.at,
        action: ACT.action,
        actor: ACT.actor,
        userId: ACT.userId,
        details: ACT.details,
      })
      .from(ACT)
      .where(and(inArray(ACT.taskId, chunk), eq(ACT.action, "task.mentioned")));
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
  /** False to skip timeline entries. */
  timeline?: boolean;
  actor?: string | null;
  userId?: string | null;
  createdAt?: string;
};

/**
 * Brings `task_mentions` in step with one saved text (a task's notes or one comment) inside the
 * caller's transaction. Existing id texts keep their target even after the target moved away; only
 * the first `MAX_MENTIONS_PER_TEXT` distinct targets stay linked.
 */
export async function syncMentions(
  ctx: Ctx,
  sourceTaskId: string,
  sourceCommentId: string | null,
  text: string | null,
  opts: SyncMentionOptions = {},
): Promise<void> {
  const timeline = opts.timeline !== false;
  const existing = await sourceRows(ctx, sourceTaskId, sourceCommentId);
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
  const resolved = await resolveTargets(ctx, sourceTaskId, unresolved);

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
  const userId = opts.userId !== undefined ? opts.userId : timeline ? ctx.userId : null;
  const toInsert: NewRow<typeof M>[] = [];

  for (const [targetId, item] of desired) {
    const row = existingByTarget.get(targetId);
    if (row) {
      if (row.text !== item.text) {
        await ctx.ws.update(M).set({ text: item.text }).where(eq(M.id, row.id));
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
        userId,
        createdAt: nowIso,
      });
      added.push(targetId);
    }
  }
  for (const row of existingByTarget.values()) removed.push(row);
  if (removed.length) {
    await ctx.ws.delete(M).where(
      inArray(
        M.id,
        removed.map((row) => row.id),
      ),
    );
  }
  if (toInsert.length) {
    for (const chunk of chunks(toInsert)) {
      await ctx.ws.insert(M).values(chunk);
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
  const activities = await loadMentionActivities(ctx, sourceTaskId, sourceCommentId, unionTargets);

  for (const row of removed) {
    const activity = activities.get(row.targetTaskId);
    if (!activity) continue;
    const [targetRow] = await ctx.ws
      .select({ boardId: A.boardId })
      .from(A)
      .where(eq(A.id, row.targetTaskId))
      .limit(1);
    const boardId = targetRow?.boardId ?? null;
    emitChange(ctx, {
      entity: "task",
      id: row.targetTaskId,
      boardId,
      action: "updated",
    });
  }

  if (added.length) {
    const [source] = await ctx.ws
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
      .limit(1);
    const sourceIdentifier = source ? taskIdentifierOf(source.key, source.number) : null;
    const targets = new Map<string, { boardId: string; title: string | null }>();
    for (const chunk of chunks(added)) {
      for (const row of await ctx.ws
        .select({ id: A.id, boardId: A.boardId, title: A.title })
        .from(A)
        .where(inArray(A.id, chunk))) {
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
      await logActivity(ctx, {
        taskId: targetId,
        boardId: target.boardId,
        action: "task.mentioned",
        actor: ctx.actor,
        userId: ctx.userId,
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

async function loadMentionRefs(
  ctx: Ctx,
  column: "task" | "comment",
  ids: string[],
): Promise<Map<string, TaskMentionRef[]>> {
  const out = new Map<string, TaskMentionRef[]>();
  for (const chunk of chunks([...new Set(ids)])) {
    if (!chunk.length) continue;
    const rows = await ctx.ws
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
      })
      .from(M)
      .innerJoin(A, eq(A.id, M.targetTaskId))
      .where(
        and(
          inArray(column === "task" ? M.sourceTaskId : M.sourceCommentId, chunk),
          column === "task" ? isNull(M.sourceCommentId) : sql`${M.sourceCommentId} is not null`,
        ),
      )
      .orderBy(asc(M.createdAt), asc(M.seq));
    for (const row of await withBoardKeys(ctx, rows)) {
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
export async function loadTaskMentions(ctx: Ctx, taskIds: string[]): Promise<Map<string, TaskMentionRef[]>> {
  return loadMentionRefs(ctx, "task", taskIds);
}

/** Mentions in comments, keyed by comment id. */
export async function loadCommentMentions(
  ctx: Ctx,
  commentIds: string[],
): Promise<Map<string, TaskMentionRef[]>> {
  return loadMentionRefs(ctx, "comment", commentIds);
}

/** Copy a task's description mentions to its duplicate without writing timeline entries. */
export async function copyTaskMentions(
  ctx: Ctx,
  fromTaskId: string,
  toTaskId: string,
  actor: string | null,
  userId: string | null,
  createdAt: string,
): Promise<void> {
  const rows = await ctx.ws
    .select()
    .from(M)
    .where(and(eq(M.sourceTaskId, fromTaskId), isNull(M.sourceCommentId)))
    .orderBy(asc(M.createdAt), asc(M.seq));
  if (!rows.length) return;
  await ctx.ws.insert(M).values(
    rows.slice(0, MAX_MENTIONS_PER_TEXT).map((row) => ({
      id: randomUUID(),
      sourceTaskId: toTaskId,
      sourceCommentId: null,
      targetTaskId: row.targetTaskId,
      text: row.text,
      actor,
      userId,
      createdAt,
    })),
  );
}

/** Task references mentioning `targetTaskId`, newest first, optionally capped; see countMentionedIn. */
export async function listMentionedIn(
  ctx: Ctx,
  targetTaskId: string,
  opts: { limit?: number } = {},
): Promise<MentionedInRef[]> {
  const query = ctx.ws
    .select({
      sourceTaskId: M.sourceTaskId,
      sourceCommentId: M.sourceCommentId,
      text: M.text,
      at: M.createdAt,
      actor: M.actor,
      userId: M.userId,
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
    .orderBy(desc(M.seq));
  const rows =
    opts.limit === undefined ? await query : await query.limit(Math.max(0, Math.floor(opts.limit)));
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
      userId: row.userId,
      deleted: Boolean(row.taskDeletedAt) || commentDeleted,
    };
  });
}

/** Total number of task references mentioning `targetTaskId`, including trashed sources. */
export async function countMentionedIn(ctx: Ctx, targetTaskId: string): Promise<number> {
  const [row] = await ctx.ws
    .select({ n: sql<number>`count(*)` })
    .from(M)
    .where(eq(M.targetTaskId, targetTaskId));
  return Number(row?.n ?? 0);
}
