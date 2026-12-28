import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { getAgentSeenCursor } from "../agentSeen";
import type { DefaultStage } from "../constants";
import { type Ctx, emitChange, snapshot, tx } from "../ctx";
import { normalizeBoardKey, suggestBoardKey } from "../identifiers";
import { getSharedSettings } from "../sharedSettings";
import { dayKey } from "../time";
import { logActivity } from "./activity";
import { defaultBoardIdSql, readDefaultBoardId } from "./boardDefaults";
import { lockBoard, lockBoardList, lockBoards } from "./locks";
import { diff, nextBoardPosition } from "./shared";
import { assertBoardKeyFree, resolveBoardIdForKey, retireBoardKey, uniqueBoardKey } from "./taskIdentifiers";
import { batchIdOf, restoreBatch, softDelete } from "./trash";

type BoardRow = typeof schema.boards.$inferSelect;
export type Board = BoardRow & { starred: boolean; isDefault: boolean };
export type BoardStage = typeof schema.boardStages.$inferSelect;

export const DEFAULT_BOARD_NAME = "Personal";

export type BoardWithCounts = Board & {
  stageCount: number;
  /** Open top-level tasks. */
  openCount: number;
  overdueCount: number;
};

const B = schema.boards;
const S = schema.boardStages;
const A = schema.tasks;
const STARS = schema.userBoardStars;
const liveBoards = isNull(B.deletedAt);

function starredSql(ctx: Ctx) {
  return ctx.userId
    ? sql<boolean>`exists (select 1 from user_board_stars s where s.user_id = ${ctx.userId} and s.board_id = ${B.id})`
    : sql<boolean>`false`;
}

function boardSelection(ctx: Ctx) {
  return {
    ...getTableColumns(B),
    starred: starredSql(ctx),
    isDefault: sql<boolean>`coalesce(${B.id} = ${defaultBoardIdSql(ctx.userId)}, false)`,
  };
}

/** The first live stage of a board (where new tasks and recurrence occurrences land). */
export async function firstStage(ctx: Ctx, boardId: string): Promise<BoardStage | null> {
  const [row] = await ctx.db
    .select()
    .from(S)
    .where(and(eq(S.boardId, boardId), isNull(S.deletedAt)))
    .orderBy(asc(S.position), asc(S.createdAt))
    .limit(1);
  return row ?? null;
}

async function liveStages(ctx: Ctx, boardId: string): Promise<BoardStage[]> {
  return await ctx.db
    .select()
    .from(S)
    .where(and(eq(S.boardId, boardId), isNull(S.deletedAt)))
    .orderBy(asc(S.position), asc(S.createdAt));
}

/** Live boards in the caller's order: starred first, each group in the shared order. */
export async function listBoards(
  ctx: Ctx,
  opts: { includeArchived?: boolean } = {},
): Promise<BoardWithCounts[]> {
  return await snapshot(ctx, (ctx) => readBoards(ctx, opts));
}

async function readBoards(ctx: Ctx, opts: { includeArchived?: boolean }): Promise<BoardWithCounts[]> {
  const now = ctx.now();
  const today = dayKey(now, ctx.tz);
  const nowIso = now.toISOString();
  const open = await ctx.db
    .select({ boardId: A.boardId, n: sql<number>`count(*)` })
    .from(A)
    .where(and(isNull(A.deletedAt), isNull(A.parentTaskId), eq(A.status, "open")))
    .groupBy(A.boardId);
  const overdue = await ctx.db
    .select({ boardId: A.boardId, n: sql<number>`count(*)` })
    .from(A)
    .where(
      and(
        isNull(A.deletedAt),
        isNull(A.parentTaskId),
        eq(A.status, "open"),
        sql`((${A.dueDate} is not null and ${A.dueDate} < ${today}::date) or (${A.dueAt} is not null and ${A.dueAt} < ${nowIso}::timestamptz))`,
      ),
    )
    .groupBy(A.boardId);
  const stages = await ctx.db
    .select({ boardId: S.boardId, n: sql<number>`count(*)` })
    .from(S)
    .where(isNull(S.deletedAt))
    .groupBy(S.boardId);
  const openOf = new Map(open.map((r) => [r.boardId, Number(r.n)]));
  const overdueOf = new Map(overdue.map((r) => [r.boardId, Number(r.n)]));
  const stageOf = new Map(stages.map((r) => [r.boardId, Number(r.n)]));

  const where = opts.includeArchived ? liveBoards : and(liveBoards, isNull(B.archivedAt));
  const base = ctx.db
    .select({
      ...getTableColumns(B),
      starred: ctx.userId ? sql<boolean>`${STARS.userId} is not null` : sql<boolean>`false`,
      isDefault: sql<boolean>`coalesce(${B.id} = ${defaultBoardIdSql(ctx.userId)}, false)`,
    })
    .from(B);
  const joined = ctx.userId
    ? base.leftJoin(STARS, and(eq(STARS.userId, ctx.userId), eq(STARS.boardId, B.id)))
    : base;
  const boards = await joined
    .where(where)
    .orderBy(
      ctx.userId ? sql`case when ${STARS.userId} is not null then 0 else 1 end` : sql`0`,
      asc(B.position),
      asc(B.createdAt),
      sql`${B.id} collate "C" asc`,
    );
  return boards.map((board) => ({
    ...board,
    stageCount: stageOf.get(board.id) ?? 0,
    openCount: openOf.get(board.id) ?? 0,
    overdueCount: overdueOf.get(board.id) ?? 0,
  }));
}

/**
 * Resolves a board id or key (case-insensitive, including retired keys) to the stored board id.
 * Includes trashed boards so restore routes can find them; callers that need a live board use
 * `getBoard`/`requireBoard`. Returns null when nothing matches.
 */
export async function resolveBoardId(ctx: Ctx, idOrKey: string): Promise<string | null> {
  const value = idOrKey.trim();
  if (!value) return null;
  const [byId] = await ctx.db.select({ id: B.id }).from(B).where(eq(B.id, value)).limit(1);
  if (byId) return byId.id;
  const [byIdCi] = await ctx.db
    .select({ id: B.id })
    .from(B)
    .where(sql`lower(${B.id}) = ${value.toLowerCase()}`)
    .limit(1);
  if (byIdCi) return byIdCi.id;
  const byKey = await resolveBoardIdForKey(ctx, value);
  if (!byKey) return null;
  const [board] = await ctx.db.select({ id: B.id }).from(B).where(eq(B.id, byKey)).limit(1);
  return board?.id ?? null;
}

export async function getBoard(ctx: Ctx, idOrKey: string): Promise<Board | null> {
  const id = (await resolveBoardId(ctx, idOrKey)) ?? idOrKey;
  const [row] = await ctx.db
    .select(boardSelection(ctx))
    .from(B)
    .where(and(eq(B.id, id), liveBoards))
    .limit(1);
  return row ?? null;
}

export async function requireBoard(ctx: Ctx, idOrKey: string): Promise<Board> {
  const board = await getBoard(ctx, idOrKey);
  if (!board) throw new ServiceError("not_found", "Board not found");
  return board;
}

/** Requires a live, active (not archived) board. */
export async function requireActiveBoard(ctx: Ctx, idOrKey: string): Promise<Board> {
  const board = await requireBoard(ctx, idOrKey);
  if (board.archivedAt) {
    throw new ServiceError("invalid", "This board is archived; unarchive it first");
  }
  return board;
}

/** The caller's default board: their own if live and active, else the first active board in shared order. */
export async function getDefaultBoardId(ctx: Ctx): Promise<string | null> {
  return await readDefaultBoardId(ctx);
}

export type NewBoardInput = {
  name?: string | null;
  description?: string | null;
  /** Short uppercase identifier prefix; a unique one is suggested from the name when omitted. */
  key?: string | null;
  /** Explicit stage names instead of the default stages from the settings. */
  stages?: string[];
};

/** Creates a board and its stages. */
export async function createBoard(
  ctx: Ctx,
  input: NewBoardInput = {},
): Promise<Board & { stages: BoardStage[] }> {
  return await tx(ctx, async (ctx) => {
    await lockBoardList(ctx);
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    const name = input.name?.trim() || "Untitled board";
    const key = input.key?.trim()
      ? normalizeBoardKey(input.key)
      : await uniqueBoardKey(ctx, suggestBoardKey(name));
    await assertBoardKeyFree(ctx, key);
    const newStages: DefaultStage[] = input.stages?.length
      ? input.stages.map((stage) => ({ name: stage.trim() || "Backlog", color: null }))
      : (await getSharedSettings(ctx.db)).defaultStages;
    await ctx.db.insert(B).values({
      id,
      name,
      key,
      description: input.description?.trim() || null,
      position: await nextBoardPosition(ctx),
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const board = await requireBoard(ctx, id);
    emitChange(ctx, { entity: "board", id, boardId: id, action: "created" });
    await logActivity(ctx, { boardId: id, action: "board.created", details: { name } });

    const stages: BoardStage[] = [];
    let position = 1000;
    for (const { name: stageName, color } of newStages) {
      const stageId = randomUUID();
      await ctx.db.insert(S).values({
        id: stageId,
        boardId: id,
        name: stageName,
        color,
        position,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const [stage] = await ctx.db.select().from(S).where(eq(S.id, stageId)).limit(1);
      if (!stage) throw new ServiceError("not_found", "Stage not found");
      emitChange(ctx, { entity: "stage", id: stageId, boardId: id, action: "created" });
      await logActivity(ctx, { boardId: id, action: "board_stage.created", details: { name: stage.name } });
      stages.push(stage);
      position += 1000;
    }
    return { ...board, stages };
  });
}

/** Returns the caller's default board (creating "Personal" when none exists). Idempotent. */
export async function ensureDefaultBoard(ctx: Ctx): Promise<Board & { stages: BoardStage[] }> {
  return await tx(ctx, async (ctx) => {
    await lockBoardList(ctx);
    const existing = await getDefaultBoardId(ctx);
    if (existing) {
      const board = await requireBoard(ctx, existing);
      return { ...board, stages: await liveStages(ctx, board.id) };
    }
    return await createBoard(ctx, { name: DEFAULT_BOARD_NAME });
  });
}

export type BoardPatch = {
  name?: string | null;
  description?: string | null;
  key?: string | null;
  starred?: boolean;
};

export async function updateBoard(ctx: Ctx, idOrKey: string, patch: BoardPatch): Promise<Board> {
  if (patch.starred !== undefined && ctx.role === null) {
    throw new ServiceError("forbidden", "Only a signed-in session can star a board");
  }
  return await tx(ctx, async (ctx) => {
    if (patch.key !== undefined) await lockBoardList(ctx);
    const { id } = await requireBoard(ctx, idOrKey);
    await lockBoards(ctx, [id], patch.key !== undefined ? "exclusive" : "change");
    const before = await requireBoard(ctx, id);
    const nowIso = ctx.now().toISOString();
    const values: Partial<typeof B.$inferInsert> = {};
    if (patch.name !== undefined) values.name = patch.name?.trim() || "Untitled board";
    if (patch.description !== undefined) values.description = patch.description?.trim() || null;
    if (patch.key !== undefined) {
      const key = normalizeBoardKey(patch.key ?? "");
      if (key !== before.key) {
        await assertBoardKeyFree(ctx, key, id);
        await retireBoardKey(ctx, before.key, id);
        values.key = key;
      }
    }
    let sharedChanged = false;
    if (Object.keys(values).length) {
      values.updatedAt = nowIso;
      await ctx.db.update(B).set(values).where(eq(B.id, id));
      sharedChanged = true;
    }
    let starChanged = false;
    if (patch.starred !== undefined && patch.starred !== before.starred) {
      if (!ctx.userId || ctx.role === null) {
        throw new ServiceError("forbidden", "Only a signed-in session can star a board");
      }
      if (patch.starred) {
        await ctx.db
          .insert(STARS)
          .values({ userId: ctx.userId, boardId: id, starredAt: nowIso })
          .onConflictDoNothing();
      } else {
        await ctx.db.delete(STARS).where(and(eq(STARS.userId, ctx.userId), eq(STARS.boardId, id)));
      }
      starChanged = true;
    }
    const after = await requireBoard(ctx, id);
    if (sharedChanged) {
      const changes = diff(
        { name: before.name, description: before.description, key: before.key },
        { name: after.name, description: after.description, key: after.key },
      );
      if (Object.keys(changes).length) {
        emitChange(ctx, { entity: "board", id, boardId: id, action: "updated" });
        await logActivity(ctx, { boardId: id, action: "board.updated", details: { changes } });
      }
    }
    if (starChanged && ctx.userId) {
      emitChange(ctx, {
        entity: "board",
        id,
        boardId: id,
        action: patch.starred ? "starred" : "unstarred",
        audience: { userIds: [ctx.userId], sessionsOnly: true },
      });
    }
    return after;
  });
}

export async function starBoard(ctx: Ctx, id: string, starred: boolean): Promise<Board> {
  return await updateBoard(ctx, id, { starred });
}

/**
 * Writes the caller's stored default board (or clears it) inside a transaction. Locks the chosen
 * board share and then the state row, checks the board is live and active, and fills in a missing
 * seen marker so a state row created here never hides agent changes. Returns the board id or null.
 */
export async function writeDefaultBoard(ctx: Ctx, idOrKey: string | null): Promise<string | null> {
  if (!ctx.userId) throw new ServiceError("forbidden", "A default board belongs to an account");
  const userId = ctx.userId;
  let id: string | null = null;
  if (idOrKey !== null) {
    id = (await resolveBoardId(ctx, idOrKey)) ?? idOrKey;
    await lockBoards(ctx, [id], "share");
    const board = await requireBoard(ctx, id);
    if (board.archivedAt) {
      throw new ServiceError("invalid", "This board is archived; unarchive it first");
    }
  }
  const nowIso = ctx.now().toISOString();
  const marker = await getAgentSeenCursor(ctx);
  await ctx.db
    .insert(schema.userWorkspaceState)
    .values({
      userId,
      defaultBoardId: id,
      agentSeenAt: marker?.at ?? nowIso,
      agentSeenSeq: marker?.seq ?? 0,
      updatedAt: nowIso,
    })
    .onConflictDoNothing();
  const [state] = await ctx.db
    .select({
      defaultBoardId: schema.userWorkspaceState.defaultBoardId,
      agentSeenAt: schema.userWorkspaceState.agentSeenAt,
      agentSeenSeq: schema.userWorkspaceState.agentSeenSeq,
    })
    .from(schema.userWorkspaceState)
    .where(eq(schema.userWorkspaceState.userId, userId))
    .limit(1)
    .for("no key update");
  if (!state) throw new ServiceError("not_found", "Workspace state not found");
  const markerMissing = state.agentSeenAt === null || state.agentSeenSeq === null;
  const changed = state.defaultBoardId !== id;
  if (changed || markerMissing) {
    await ctx.db
      .update(schema.userWorkspaceState)
      .set({
        defaultBoardId: id,
        agentSeenAt: state.agentSeenAt ?? marker?.at ?? nowIso,
        agentSeenSeq: state.agentSeenSeq === null ? (marker?.seq ?? 0) : Number(state.agentSeenSeq),
        updatedAt: nowIso,
      })
      .where(eq(schema.userWorkspaceState.userId, userId));
  }
  if (changed && id !== null) {
    emitChange(ctx, {
      entity: "board",
      id,
      boardId: id,
      action: "default",
      audience: { userIds: [userId], sessionsOnly: true },
    });
  }
  return id;
}

/** Makes a board the caller's default (the target of quick-add and tasks created without a board). */
export async function setDefaultBoard(ctx: Ctx, idOrKey: string): Promise<Board> {
  if (ctx.role === null) {
    throw new ServiceError("forbidden", "Only a signed-in session can change the default board");
  }
  return await tx(ctx, async (ctx) => {
    if (ctx.role === null) {
      throw new ServiceError("forbidden", "Only a signed-in session can change the default board");
    }
    const id = await writeDefaultBoard(ctx, idOrKey);
    return await requireBoard(ctx, id as string);
  });
}

/** Live, active boards in shared order. */
async function activeBoardRows(ctx: Ctx): Promise<Pick<BoardRow, "id" | "position">[]> {
  return await ctx.db
    .select({ id: B.id, position: B.position })
    .from(B)
    .where(and(liveBoards, isNull(B.archivedAt)))
    .orderBy(asc(B.position), asc(B.createdAt));
}

/** Writes positions for an explicit active-board order, stepped by 1000. */
async function writeBoardPositions(ctx: Ctx, ids: string[], nowIso: string): Promise<void> {
  const current = new Map((await activeBoardRows(ctx)).map((board) => [board.id, board.position]));
  for (const [i, id] of ids.entries()) {
    const position = (i + 1) * 1000;
    if (current.get(id) === position) continue;
    await ctx.db.update(B).set({ position, updatedAt: nowIso }).where(eq(B.id, id));
  }
}

/**
 * Reorders the active boards to an explicit id sequence. Every live, non-archived board must be
 * present exactly once; archived boards keep their position.
 */
export async function reorderBoards(ctx: Ctx, ids: string[]): Promise<void> {
  await tx(ctx, async (ctx) => {
    await lockBoardList(ctx);
    const active = (await activeBoardRows(ctx)).map((board) => board.id);
    await lockBoards(ctx, active, "change");
    const known = new Set((await activeBoardRows(ctx)).map((board) => board.id));
    const wanted = [...new Set(ids)];
    if (wanted.length !== ids.length || wanted.length !== known.size || wanted.some((id) => !known.has(id))) {
      throw new ServiceError("invalid", "ids: the list must contain every active board exactly once");
    }
    await writeBoardPositions(ctx, wanted, ctx.now().toISOString());
    for (const id of wanted) emitChange(ctx, { entity: "board", id, boardId: id, action: "reordered" });
    await logActivity(ctx, {
      boardId: wanted[0] ?? null,
      action: "board.reordered",
      details: { ids: wanted },
    });
  });
}

/** Hides a board from active lists (or brings it back) without touching its contents. */
export async function archiveBoard(ctx: Ctx, idOrKey: string, archived = true): Promise<Board> {
  return await tx(ctx, async (ctx) => {
    if (!archived) await lockBoardList(ctx);
    const before = await lockBoard(ctx, idOrKey, "exclusive");
    const id = before.id;
    const archivedAt = archived ? ctx.now().toISOString() : null;
    if (before.archivedAt === archivedAt) return before;
    await ctx.db
      .update(B)
      .set({
        archivedAt,
        updatedAt: ctx.now().toISOString(),
        ...(archived ? {} : { position: await nextBoardPosition(ctx) }),
      })
      .where(eq(B.id, id));
    const after = await requireBoard(ctx, id);
    const changes = diff(before, after);
    delete changes.starred;
    delete changes.isDefault;
    emitChange(ctx, {
      entity: "board",
      id,
      boardId: id,
      action: archived ? "archived" : "unarchived",
    });
    await logActivity(ctx, {
      boardId: id,
      action: archived ? "board.archived" : "board.unarchived",
      details: { changes },
    });
    return after;
  });
}

/** Soft-deletes a board with its stages, tasks and comments (one trash batch). */
export async function deleteBoard(ctx: Ctx, idOrKey: string): Promise<boolean> {
  return await tx(ctx, async (ctx) => {
    const { id } = await lockBoard(ctx, idOrKey, "exclusive");
    const deleted = await softDelete(ctx, "board", id);
    if (deleted) await logActivity(ctx, { boardId: id, action: "board.deleted" });
    return deleted;
  });
}

export async function restoreBoard(ctx: Ctx, idOrKey: string) {
  const id = (await resolveBoardId(ctx, idOrKey)) ?? idOrKey;
  return await restoreBatch(ctx, batchIdOf("board", id));
}
