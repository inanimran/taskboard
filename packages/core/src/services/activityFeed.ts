import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { type Ctx, snapshot } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import { enrichActivityDetails } from "./activity";
import {
  agentDisplayName,
  isEffectiveAgentActivity,
  listUnseenAgentActivityWithLineage,
  openQuestionOnlyRoots,
  taskLineage,
} from "./agentActivity";
import { onActiveBoard } from "./boardAccess";
import { resolveBoardId } from "./boards";
import { openQuestionTaskIds } from "./questions";
import { reminderRecipientSql } from "./recipients";
import { chunks } from "./util";

const A = schema.taskActivity;
const T = schema.tasks;
const B = schema.boards;
const GROUP_WINDOW_MS = 5 * 60_000;
const FETCH_BATCH = 100;

export type ActivityFeedActorKind = "all" | "everyone" | "agents" | "owner" | "me";

export type ActivityFeedQuery = {
  boardId?: string;
  actor?: ActivityFeedActorKind;
  cursor?: string;
  limit?: number;
};

export type ActivityFeedTask = {
  id: string;
  identifier: string | null;
  title: string | null;
  boardId: string | null;
  boardName: string | null;
  deleted: boolean;
};

export type ActivityFeedEvent = {
  id: string;
  taskId: string | null;
  boardId: string | null;
  action: string;
  actor: string | null;
  userId: string | null;
  details: Record<string, unknown> | null;
  batchId: string | null;
  at: string;
};

export type ActivityFeedEntry = {
  id: string;
  task: ActivityFeedTask;
  actor: string | null;
  userId: string | null;
  actorKind: "agent" | "owner";
  actorName: string;
  /** Newest event time in this group. */
  at: string;
  /** Oldest event time in this group. */
  earliestAt: string;
  events: ActivityFeedEvent[];
};

export type ActivityUnseenCounts = {
  /** Distinct top-level tasks counted once across the categories. */
  count: number;
  agentChanges: number;
  questions: number;
  reminders: number;
  assignments: number;
};

export type ActivityFeedResult = {
  entries: ActivityFeedEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  /** Newest event id on this page, suitable for POST /agent-changes/seen { eventId }. */
  latestEventId: string | null;
  unseen: ActivityUnseenCounts;
};

/** What a page ends at. Its number is one counter for the whole server, so the outside never sees it. */
type Position = { at: string; rowId: number };
type Cursor = { at: string; id: string };

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): Cursor {
  try {
    const { at, id } = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<Cursor>;
    if (typeof at === "string" && typeof id === "string" && id.length <= 100) {
      const date = new Date(at);
      if (date.getUTCFullYear() >= 1) return { at: date.toISOString(), id };
    }
  } catch {
    // fall through to the validation error
  }
  throw new ServiceError("invalid", "cursor: invalid page cursor");
}

/**
 * Where a page goes on. An event that is gone, or was never here, leaves only its time to go by. Then
 * everything of that moment comes again, since nobody can say which of it was shown; clients drop what
 * they have by the ids of its events.
 */
async function positionOf(ctx: Ctx, { at, id }: Cursor): Promise<Position> {
  const [row] = await ctx.ws.select({ at: A.at, rowId: A.seq }).from(A).where(eq(A.id, id)).limit(1);
  return row ? { at: row.at, rowId: Number(row.rowId) } : { at, rowId: Number.MAX_SAFE_INTEGER };
}

type FeedRow = {
  id: string;
  taskId: string | null;
  boardId: string | null;
  action: string;
  actor: string | null;
  userId: string | null;
  details: Record<string, unknown> | null;
  batchId: string | null;
  at: string;
  rowId: number;
};

async function toEvent(row: FeedRow, ctx: Ctx): Promise<ActivityFeedEvent> {
  return {
    id: row.id,
    taskId: row.taskId,
    boardId: row.boardId,
    action: row.action,
    actor: row.actor,
    userId: row.userId,
    details: await enrichActivityDetails(ctx, row.action, row.details),
    batchId: row.batchId,
    at: row.at,
  };
}

function actorKindOf(actor: string | null): "agent" | "owner" {
  return actor?.startsWith("token:") ? "agent" : "owner";
}

/**
 * Activity feed across all boards, newest first, in cursor pages. Consecutive visible changes to
 * one task by one actor within five minutes form one entry. The cursor points at the last event of
 * the last group, so later inserts never shift a page and groups are never split or repeated.
 */
export async function getActivityFeed(ctx: Ctx, query: ActivityFeedQuery = {}): Promise<ActivityFeedResult> {
  return await snapshot(ctx, (ctx) => readActivityFeed(ctx, query));
}

async function readActivityFeed(ctx: Ctx, query: ActivityFeedQuery): Promise<ActivityFeedResult> {
  const limit = Math.max(1, Math.floor(query.limit ?? 30));
  const rawActor = query.actor ?? "all";
  const actorKind = rawActor === "everyone" ? "all" : rawActor;
  const boardId = query.boardId ? ((await resolveBoardId(ctx, query.boardId)) ?? query.boardId) : undefined;
  let cursor = query.cursor ? await positionOf(ctx, decodeCursor(query.cursor)) : null;

  const where = [
    isNotNull(A.taskId),
    sql`${A.action} not in ('task.reordered', 'task.reminded', 'task.bulk_updated', 'task.batch_undone', 'task.mentioned')`,
    ...(boardId ? [eq(A.boardId, boardId)] : []),
    ...(actorKind === "agents" ? [sql`left(${A.actor}, 6) = 'token:'`] : []),
    ...(actorKind === "owner" ? [sql`coalesce(left(${A.actor}, 6), '') <> 'token:'`] : []),
    ...(actorKind === "me"
      ? [sql`${A.userId} = ${ctx.userId}`, sql`coalesce(left(${A.actor}, 6), '') <> 'token:'`]
      : []),
  ];

  type RawGroup = { taskId: string; actor: string | null; userId: string | null; rows: FeedRow[] };
  const groups: RawGroup[] = [];
  let stoppedAtNextGroup = false;

  const joinable = (group: RawGroup | undefined, row: FeedRow): boolean => {
    if (!group) return false;
    const newest = group.rows[0];
    const oldest = group.rows[group.rows.length - 1];
    if (!newest || !oldest) return false;
    return (
      group.taskId === row.taskId &&
      (group.actor ?? null) === (row.actor ?? null) &&
      (group.userId ?? null) === (row.userId ?? null) &&
      Date.parse(oldest.at) - Date.parse(row.at) <= GROUP_WINDOW_MS &&
      Date.parse(row.at) <= Date.parse(newest.at)
    );
  };

  while (!stoppedAtNextGroup) {
    const older = cursor
      ? sql`(${A.at}, ${A.seq}) < (${cursor.at}::timestamptz, ${cursor.rowId}::bigint)`
      : undefined;
    const batch = (
      await ctx.ws
        .select({
          id: A.id,
          taskId: A.taskId,
          boardId: A.boardId,
          action: A.action,
          actor: A.actor,
          userId: A.userId,
          details: A.details,
          batchId: A.batchId,
          at: A.at,
          rowId: A.seq,
        })
        .from(A)
        .where(and(...where, ...(older ? [older] : [])))
        .orderBy(desc(A.at), desc(A.seq))
        .limit(FETCH_BATCH)
    ).map((row) => ({ ...row, rowId: Number(row.rowId) }));
    if (!batch.length) break;

    for (const raw of batch) {
      if (raw.taskId === null) continue;
      if (!isEffectiveAgentActivity(raw.action, raw.details)) continue;
      const taskId = raw.taskId;
      const row: FeedRow & { taskId: string } = { ...raw, taskId };
      const last = groups[groups.length - 1];
      if (groups.length >= limit) {
        if (!joinable(last, row)) {
          stoppedAtNextGroup = true;
          break;
        }
        last?.rows.push(row);
        continue;
      }
      if (joinable(last, row) && last) {
        last.rows.push(row);
      } else {
        groups.push({ taskId, actor: row.actor, userId: row.userId, rows: [row] });
      }
    }
    if (stoppedAtNextGroup) break;
    const tail = batch[batch.length - 1];
    if (!tail) break;
    cursor = { at: tail.at, rowId: tail.rowId };
    if (batch.length < FETCH_BATCH) break;
  }

  // Load task and board snapshots (trashed tasks stay readable by title).
  const taskIds = [...new Set(groups.map((group) => group.taskId))];
  const taskRows = new Map<string, typeof T.$inferSelect>();
  for (const chunk of chunks(taskIds)) {
    for (const row of await ctx.ws.select().from(T).where(inArray(T.id, chunk))) {
      taskRows.set(row.id, row);
    }
  }
  const boardIds = new Set<string>();
  for (const row of taskRows.values()) boardIds.add(row.boardId);
  for (const group of groups) {
    for (const row of group.rows) if (row.boardId) boardIds.add(row.boardId);
  }
  const boardRows = new Map<string, typeof B.$inferSelect>();
  for (const chunk of chunks([...boardIds])) {
    for (const row of await ctx.ws.select().from(B).where(inArray(B.id, chunk))) {
      boardRows.set(row.id, row);
    }
  }

  const entries: ActivityFeedEntry[] = [];
  for (const group of groups) {
    const newest = group.rows[0];
    const oldest = group.rows[group.rows.length - 1];
    if (!newest || !oldest) throw new Error("Empty activity group");
    const taskRow = taskRows.get(group.taskId);
    const fallbackBoardId = taskRow?.boardId ?? newest.boardId ?? null;
    const board = fallbackBoardId ? boardRows.get(fallbackBoardId) : undefined;
    const fallbackTitle = (() => {
      for (const row of group.rows) {
        if (
          (row.action === "task.created" || row.action === "task.spawned") &&
          row.details &&
          typeof row.details.title === "string"
        ) {
          return row.details.title;
        }
      }
      return null;
    })();
    const task: ActivityFeedTask = taskRow
      ? {
          id: taskRow.id,
          identifier: taskIdentifierOf(board?.key ?? "TSK", taskRow.number),
          title: taskRow.title,
          boardId: taskRow.boardId,
          boardName: board?.name ?? null,
          deleted: Boolean(taskRow.deletedAt),
        }
      : {
          id: group.taskId,
          identifier: null,
          title: fallbackTitle,
          boardId: fallbackBoardId,
          boardName: board?.name ?? null,
          deleted: true,
        };
    const kind = actorKindOf(group.actor);
    const events: ActivityFeedEvent[] = [];
    for (const row of group.rows) events.push(await toEvent(row, ctx));
    entries.push({
      id: newest.id,
      task,
      actor: group.actor,
      userId: group.userId,
      actorKind: kind,
      actorName: agentDisplayName(group.actor) ?? "Unknown",
      at: newest.at,
      earliestAt: oldest.at,
      events,
    });
  }

  const lastGroup = groups[groups.length - 1];
  const lastRow = lastGroup?.rows[lastGroup.rows.length - 1];
  const hasMore = stoppedAtNextGroup;
  const nextCursor = hasMore && lastRow ? encodeCursor({ at: lastRow.at, id: lastRow.id }) : null;

  return {
    entries,
    nextCursor,
    hasMore,
    latestEventId: entries[0]?.events[0]?.id ?? null,
    unseen: await activityUnseenCounts(ctx),
  };
}

/** Sidebar number: unseen agent changes, open questions and unconfirmed reminders, once per task. */
export async function activityUnseenCounts(ctx: Ctx): Promise<ActivityUnseenCounts> {
  return await snapshot(ctx, readUnseenCounts);
}

async function readUnseenCounts(ctx: Ctx): Promise<ActivityUnseenCounts> {
  const { rows, lineage: agentLineage } = await listUnseenAgentActivityWithLineage(ctx);
  const questionOnlyRoots = await openQuestionOnlyRoots(ctx, rows, agentLineage);
  const agentIds = [...new Set(rows.map((row) => row.taskId))];
  const questionIds = [...(await openQuestionTaskIds(ctx, undefined, { recipientOnly: true }))];
  const reminderRows = await ctx.ws
    .select({ id: T.id })
    .from(T)
    .where(
      and(
        isNull(T.deletedAt),
        onActiveBoard(ctx, T.boardId),
        eq(T.status, "open"),
        isNotNull(T.remindedAt),
        isNull(T.reminderSeenAt),
        ctx.userId ? sql`${reminderRecipientSql(ctx, T)} = ${ctx.userId}` : sql`false`,
      ),
    );
  const reminderIds = reminderRows.map((row) => row.id);
  const assignmentRows = ctx.userId
    ? await ctx.ws
        .select({ id: T.id })
        .from(T)
        .where(
          and(
            isNull(T.deletedAt),
            onActiveBoard(ctx, T.boardId),
            eq(T.status, "open"),
            eq(T.assigneeId, ctx.userId),
            isNull(T.assignmentSeenAt),
          ),
        )
    : [];
  const assignmentIds = assignmentRows.map((row) => row.id);

  const allIds = [...new Set([...agentIds, ...questionIds, ...reminderIds, ...assignmentIds])];
  const missing = allIds.filter((id) => !agentLineage.has(id));
  const extraLineage = missing.length ? await taskLineage(ctx, missing) : new Map<string, string[]>();
  const lineage = new Map([...agentLineage, ...extraLineage]);
  const roots = (ids: string[]): Set<string> => {
    const out = new Set<string>();
    for (const id of ids) {
      const chain = lineage.get(id) ?? [id];
      out.add(chain[chain.length - 1] ?? id);
    }
    return out;
  };
  const agentRoots = roots(agentIds);
  for (const root of questionOnlyRoots) agentRoots.delete(root);
  const questionRoots = roots(questionIds);
  const reminderRoots = roots(reminderIds);
  const assignmentRoots = roots(assignmentIds);
  const union = new Set([...agentRoots, ...questionRoots, ...reminderRoots, ...assignmentRoots]);
  return {
    count: union.size,
    agentChanges: agentRoots.size,
    questions: questionRoots.size,
    reminders: reminderRoots.size,
    assignments: assignmentRoots.size,
  };
}
