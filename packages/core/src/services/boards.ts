import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DefaultStage } from "../constants";
import { type Ctx, emitChange, snapshot, tx } from "../ctx";
import { normalizeBoardKey, suggestBoardKey } from "../identifiers";
import { getSettings } from "../settings";
import { dayKey } from "../time";
import { logActivity } from "./activity";
import { lockBoard, lockBoardList, lockBoards } from "./locks";
import { diff, nextBoardPosition } from "./shared";
import { assertBoardKeyFree, resolveBoardIdForKey, retireBoardKey, uniqueBoardKey } from "./taskIdentifiers";
import { batchIdOf, restoreBatch, softDelete } from "./trash";

export type Board = typeof schema.boards.$inferSelect;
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
const liveBoards = isNull(B.deletedAt);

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

/** Live boards in manual order, archived hidden unless asked. */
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
  const boards = await ctx.db.select().from(B).where(where).orderBy(asc(B.position), asc(B.createdAt));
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
    .select()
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

/** The default board's id, falling back to the first active live board, or null on a fresh database. */
export async function getDefaultBoardId(ctx: Ctx): Promise<string | null> {
  const [defaultBoard] = await ctx.db
    .select({ id: B.id })
    .from(B)
    .where(and(liveBoards, isNull(B.archivedAt), eq(B.isDefault, true)))
    .limit(1);
  if (defaultBoard) return defaultBoard.id;
  const [first] = await ctx.db
    .select({ id: B.id })
    .from(B)
    .where(and(liveBoards, isNull(B.archivedAt)))
    .orderBy(asc(B.position), asc(B.createdAt))
    .limit(1);
  return first?.id ?? null;
}

export type NewBoardInput = {
  name?: string | null;
  description?: string | null;
  /** Short uppercase identifier prefix; a unique one is suggested from the name when omitted. */
  key?: string | null;
  /** Explicit stage names instead of the default stages from the settings. */
  stages?: string[];
};

/** Creates a board and its stages. The first live board becomes the default. */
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
    const [existing] = await ctx.db
      .select({ id: B.id })
      .from(B)
      .where(and(liveBoards, isNull(B.archivedAt)))
      .limit(1);
    const isEmpty = !existing;
    const newStages: DefaultStage[] = input.stages?.length
      ? input.stages.map((stage) => ({ name: stage.trim() || "Backlog", color: null }))
      : (await getSettings(ctx.db)).defaultStages;
    await ctx.db.insert(B).values({
      id,
      name,
      key,
      description: input.description?.trim() || null,
      isDefault: isEmpty,
      position: await nextBoardPosition(ctx),
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const [board] = await ctx.db.select().from(B).where(eq(B.id, id)).limit(1);
    if (!board) throw new ServiceError("not_found", "Board not found");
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

/** Returns the default board (creating "Personal" when none exists). Idempotent. */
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
  return await tx(ctx, async (ctx) => {
    if (patch.key !== undefined || patch.starred !== undefined) await lockBoardList(ctx);
    const { id } = await requireBoard(ctx, idOrKey);
    // A newly starred board can shift the positions of all others.
    const others = patch.starred ? await activeBoardRows(ctx) : [];
    await lockBoards(
      ctx,
      [id, ...others.map((board) => board.id)],
      patch.key === undefined ? "change" : "exclusive",
    );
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
    if (patch.starred !== undefined) values.starred = patch.starred;
    if (Object.keys(values).length) {
      values.updatedAt = nowIso;
      await ctx.db.update(B).set(values).where(eq(B.id, id));
    }
    if (patch.starred === true && !before.starred && !before.archivedAt) {
      await placeNewlyStarredBoard(ctx, id, nowIso);
    }
    const after = await requireBoard(ctx, id);
    const changes = diff(before, after);
    if (patch.starred !== undefined) delete changes.position;
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "board", id, boardId: id, action: "updated" });
      await logActivity(ctx, { boardId: id, action: "board.updated", details: { changes } });
    }
    return after;
  });
}

export async function starBoard(ctx: Ctx, id: string, starred: boolean): Promise<Board> {
  return await updateBoard(ctx, id, { starred });
}

/** Makes a board the default (the target of quick-add and tasks created without a board). */
export async function setDefaultBoard(ctx: Ctx, idOrKey: string): Promise<Board> {
  return await tx(ctx, async (ctx) => {
    await lockBoardList(ctx);
    const { id } = await requireBoard(ctx, idOrKey);
    const previous = await ctx.db
      .select({ id: B.id })
      .from(B)
      .where(and(liveBoards, eq(B.isDefault, true)));
    await lockBoards(ctx, [id, ...previous.map((old) => old.id)], "change");
    const board = await requireBoard(ctx, id);
    if (board.archivedAt) {
      throw new ServiceError("invalid", "This board is archived; unarchive it first");
    }
    if (board.isDefault) return board;
    const nowIso = ctx.now().toISOString();
    await ctx.db.update(B).set({ isDefault: false, updatedAt: nowIso }).where(eq(B.isDefault, true));
    await ctx.db.update(B).set({ isDefault: true, updatedAt: nowIso }).where(eq(B.id, id));
    for (const old of previous) {
      emitChange(ctx, { entity: "board", id: old.id, boardId: old.id, action: "updated" });
    }
    emitChange(ctx, { entity: "board", id, boardId: id, action: "updated" });
    await logActivity(ctx, { boardId: id, action: "board.set_default" });
    return await requireBoard(ctx, id);
  });
}

/** Live, active boards in display order. */
async function activeBoardRows(ctx: Ctx): Promise<Pick<Board, "id" | "starred" | "position">[]> {
  return await ctx.db
    .select({ id: B.id, starred: B.starred, position: B.position })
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

/** Moves a newly starred board just after the last starred board, or to the top if none. */
async function placeNewlyStarredBoard(ctx: Ctx, id: string, nowIso: string): Promise<void> {
  const others = (await activeBoardRows(ctx)).filter((board) => board.id !== id);
  const lastStarred = others.findLastIndex((board) => board.starred);
  const ids = others.map((board) => board.id);
  ids.splice(lastStarred + 1, 0, id);
  await writeBoardPositions(ctx, ids, nowIso);
}

/**
 * Reorders the active boards to an explicit id sequence. Every live, non-archived board must be
 * present exactly once; archived boards keep their position. A starred board moves like any other.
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
    if (archived && before.isDefault) {
      throw new ServiceError(
        "invalid",
        "The default board cannot be archived. Make another board the default first.",
      );
    }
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
