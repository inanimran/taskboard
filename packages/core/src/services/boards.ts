import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DefaultStage } from "../constants";
import { type Ctx, emitChange, tx } from "../ctx";
import { normalizeBoardKey, suggestBoardKey } from "../identifiers";
import { getSettings } from "../settings";
import { dayKey } from "../time";
import { logActivity } from "./activity";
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
export function firstStage(ctx: Ctx, boardId: string): BoardStage | null {
  return (
    ctx.db
      .select()
      .from(S)
      .where(and(eq(S.boardId, boardId), isNull(S.deletedAt)))
      .orderBy(asc(S.position), asc(S.createdAt))
      .get() ?? null
  );
}

function liveStages(ctx: Ctx, boardId: string): BoardStage[] {
  return ctx.db
    .select()
    .from(S)
    .where(and(eq(S.boardId, boardId), isNull(S.deletedAt)))
    .orderBy(asc(S.position), asc(S.createdAt))
    .all();
}

/** Live boards in manual order, archived hidden unless asked. */
export function listBoards(ctx: Ctx, opts: { includeArchived?: boolean } = {}): BoardWithCounts[] {
  const now = ctx.now();
  const today = dayKey(now, ctx.tz);
  const nowIso = now.toISOString();
  const open = ctx.db
    .select({ boardId: A.boardId, n: sql<number>`count(*)` })
    .from(A)
    .where(and(isNull(A.deletedAt), isNull(A.parentTaskId), eq(A.status, "open")))
    .groupBy(A.boardId)
    .all();
  const overdue = ctx.db
    .select({ boardId: A.boardId, n: sql<number>`count(*)` })
    .from(A)
    .where(
      and(
        isNull(A.deletedAt),
        isNull(A.parentTaskId),
        eq(A.status, "open"),
        sql`((${A.dueHasTime} = 0 and ${A.dueAt} < ${today}) or (${A.dueHasTime} = 1 and ${A.dueAt} < ${nowIso}))`,
      ),
    )
    .groupBy(A.boardId)
    .all();
  const stages = ctx.db
    .select({ boardId: S.boardId, n: sql<number>`count(*)` })
    .from(S)
    .where(isNull(S.deletedAt))
    .groupBy(S.boardId)
    .all();
  const openOf = new Map(open.map((r) => [r.boardId, Number(r.n)]));
  const overdueOf = new Map(overdue.map((r) => [r.boardId, Number(r.n)]));
  const stageOf = new Map(stages.map((r) => [r.boardId, Number(r.n)]));

  const where = opts.includeArchived ? liveBoards : and(liveBoards, isNull(B.archivedAt));
  return ctx.db
    .select()
    .from(B)
    .where(where)
    .orderBy(asc(B.position), asc(B.createdAt))
    .all()
    .map((board) => ({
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
export function resolveBoardId(ctx: Ctx, idOrKey: string): string | null {
  const value = idOrKey.trim();
  if (!value) return null;
  const byId = ctx.db.select({ id: B.id }).from(B).where(eq(B.id, value)).get();
  if (byId) return byId.id;
  const byIdCi = ctx.db
    .select({ id: B.id })
    .from(B)
    .where(sql`lower(${B.id}) = ${value.toLowerCase()}`)
    .get();
  if (byIdCi) return byIdCi.id;
  const byKey = resolveBoardIdForKey(ctx, value);
  if (!byKey) return null;
  const board = ctx.db.select({ id: B.id }).from(B).where(eq(B.id, byKey)).get();
  return board?.id ?? null;
}

export function getBoard(ctx: Ctx, idOrKey: string): Board | null {
  const id = resolveBoardId(ctx, idOrKey) ?? idOrKey;
  return (
    ctx.db
      .select()
      .from(B)
      .where(and(eq(B.id, id), liveBoards))
      .get() ?? null
  );
}

export function requireBoard(ctx: Ctx, idOrKey: string): Board {
  const board = getBoard(ctx, idOrKey);
  if (!board) throw new ServiceError("not_found", "Board not found");
  return board;
}

/** Requires a live, active (not archived) board. */
export function requireActiveBoard(ctx: Ctx, idOrKey: string): Board {
  const board = requireBoard(ctx, idOrKey);
  if (board.archivedAt) {
    throw new ServiceError("invalid", "This board is archived; unarchive it first");
  }
  return board;
}

/** The default board's id, falling back to the first active live board, or null on a fresh database. */
export function getDefaultBoardId(ctx: Ctx): string | null {
  return (
    ctx.db
      .select({ id: B.id })
      .from(B)
      .where(and(liveBoards, isNull(B.archivedAt), eq(B.isDefault, true)))
      .get()?.id ??
    ctx.db
      .select({ id: B.id })
      .from(B)
      .where(and(liveBoards, isNull(B.archivedAt)))
      .orderBy(asc(B.position), asc(B.createdAt))
      .get()?.id ??
    null
  );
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
export function createBoard(ctx: Ctx, input: NewBoardInput = {}): Board & { stages: BoardStage[] } {
  return tx(ctx, () => {
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    const name = input.name?.trim() || "Untitled board";
    const key = input.key?.trim() ? normalizeBoardKey(input.key) : uniqueBoardKey(ctx, suggestBoardKey(name));
    assertBoardKeyFree(ctx, key);
    const isEmpty = !ctx.db
      .select({ id: B.id })
      .from(B)
      .where(and(liveBoards, isNull(B.archivedAt)))
      .get();
    const newStages: DefaultStage[] = input.stages?.length
      ? input.stages.map((stage) => ({ name: stage.trim() || "Backlog", color: null }))
      : getSettings(ctx.db).defaultStages;
    ctx.db
      .insert(B)
      .values({
        id,
        name,
        key,
        description: input.description?.trim() || null,
        isDefault: isEmpty,
        position: nextBoardPosition(ctx),
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    const board = ctx.db.select().from(B).where(eq(B.id, id)).get();
    if (!board) throw new ServiceError("not_found", "Board not found");
    emitChange(ctx, { entity: "board", id, boardId: id, action: "created" });
    logActivity(ctx, { boardId: id, action: "board.created", details: { name } });

    const stages: BoardStage[] = [];
    let position = 1000;
    for (const { name: stageName, color } of newStages) {
      const stageId = randomUUID();
      ctx.db
        .insert(S)
        .values({
          id: stageId,
          boardId: id,
          name: stageName,
          color,
          position,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      const stage = ctx.db.select().from(S).where(eq(S.id, stageId)).get();
      if (!stage) throw new ServiceError("not_found", "Stage not found");
      emitChange(ctx, { entity: "stage", id: stageId, boardId: id, action: "created" });
      logActivity(ctx, { boardId: id, action: "board_stage.created", details: { name: stage.name } });
      stages.push(stage);
      position += 1000;
    }
    return { ...board, stages };
  });
}

/** Returns the default board (creating "Personal" when none exists). Idempotent. */
export function ensureDefaultBoard(ctx: Ctx): Board & { stages: BoardStage[] } {
  const existing = getDefaultBoardId(ctx);
  if (existing) {
    const board = requireBoard(ctx, existing);
    return { ...board, stages: liveStages(ctx, board.id) };
  }
  return createBoard(ctx, { name: DEFAULT_BOARD_NAME });
}

export type BoardPatch = {
  name?: string | null;
  description?: string | null;
  key?: string | null;
  starred?: boolean;
};

export function updateBoard(ctx: Ctx, idOrKey: string, patch: BoardPatch): Board {
  return tx(ctx, () => {
    const before = requireBoard(ctx, idOrKey);
    const id = before.id;
    const nowIso = ctx.now().toISOString();
    const values: Partial<typeof B.$inferInsert> = {};
    if (patch.name !== undefined) values.name = patch.name?.trim() || "Untitled board";
    if (patch.description !== undefined) values.description = patch.description?.trim() || null;
    if (patch.key !== undefined) {
      const key = normalizeBoardKey(patch.key ?? "");
      if (key !== before.key) {
        assertBoardKeyFree(ctx, key, id);
        retireBoardKey(ctx, before.key, id);
        values.key = key;
      }
    }
    if (patch.starred !== undefined) values.starred = patch.starred;
    if (Object.keys(values).length) {
      values.updatedAt = nowIso;
      ctx.db.update(B).set(values).where(eq(B.id, id)).run();
    }
    if (patch.starred === true && !before.starred && !before.archivedAt) {
      placeNewlyStarredBoard(ctx, id, nowIso);
    }
    const after = requireBoard(ctx, id);
    const changes = diff(before, after);
    if (patch.starred !== undefined) delete changes.position;
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "board", id, boardId: id, action: "updated" });
      logActivity(ctx, { boardId: id, action: "board.updated", details: { changes } });
    }
    return after;
  });
}

export function starBoard(ctx: Ctx, id: string, starred: boolean): Board {
  return updateBoard(ctx, id, { starred });
}

/** Makes a board the default (the target of quick-add and tasks created without a board). */
export function setDefaultBoard(ctx: Ctx, idOrKey: string): Board {
  return tx(ctx, () => {
    const board = requireBoard(ctx, idOrKey);
    const id = board.id;
    if (board.isDefault) return board;
    const nowIso = ctx.now().toISOString();
    const previous = ctx.db
      .select()
      .from(B)
      .where(and(liveBoards, eq(B.isDefault, true)))
      .all();
    ctx.db.update(B).set({ isDefault: false, updatedAt: nowIso }).where(eq(B.isDefault, true)).run();
    ctx.db.update(B).set({ isDefault: true, updatedAt: nowIso }).where(eq(B.id, id)).run();
    for (const old of previous) {
      emitChange(ctx, { entity: "board", id: old.id, boardId: old.id, action: "updated" });
    }
    emitChange(ctx, { entity: "board", id, boardId: id, action: "updated" });
    logActivity(ctx, { boardId: id, action: "board.set_default" });
    return requireBoard(ctx, id);
  });
}

/** Live, active boards in display order. */
function activeBoardRows(ctx: Ctx): Pick<Board, "id" | "starred" | "position">[] {
  return ctx.db
    .select({ id: B.id, starred: B.starred, position: B.position })
    .from(B)
    .where(and(liveBoards, isNull(B.archivedAt)))
    .orderBy(asc(B.position), asc(B.createdAt))
    .all();
}

/** Writes positions for an explicit active-board order, stepped by 1000. */
function writeBoardPositions(ctx: Ctx, ids: string[], nowIso: string): void {
  const current = new Map(activeBoardRows(ctx).map((board) => [board.id, board.position]));
  ids.forEach((id, i) => {
    const position = (i + 1) * 1000;
    if (current.get(id) === position) return;
    ctx.db.update(B).set({ position, updatedAt: nowIso }).where(eq(B.id, id)).run();
  });
}

/** Moves a newly starred board just after the last starred board, or to the top if none. */
function placeNewlyStarredBoard(ctx: Ctx, id: string, nowIso: string): void {
  const others = activeBoardRows(ctx).filter((board) => board.id !== id);
  const lastStarred = others.findLastIndex((board) => board.starred);
  const ids = others.map((board) => board.id);
  ids.splice(lastStarred + 1, 0, id);
  writeBoardPositions(ctx, ids, nowIso);
}

/**
 * Reorders the active boards to an explicit id sequence. Every live, non-archived board must be
 * present exactly once; archived boards keep their position. A starred board moves like any other.
 */
export function reorderBoards(ctx: Ctx, ids: string[]): void {
  tx(ctx, () => {
    const known = new Set(activeBoardRows(ctx).map((board) => board.id));
    const wanted = [...new Set(ids)];
    if (wanted.length !== ids.length || wanted.length !== known.size || wanted.some((id) => !known.has(id))) {
      throw new ServiceError("invalid", "ids: the list must contain every active board exactly once");
    }
    writeBoardPositions(ctx, wanted, ctx.now().toISOString());
    for (const id of wanted) emitChange(ctx, { entity: "board", id, boardId: id, action: "reordered" });
    logActivity(ctx, {
      boardId: wanted[0] ?? null,
      action: "board.reordered",
      details: { ids: wanted },
    });
  });
}

/** Hides a board from active lists (or brings it back) without touching its contents. */
export function archiveBoard(ctx: Ctx, idOrKey: string, archived = true): Board {
  return tx(ctx, () => {
    const before = requireBoard(ctx, idOrKey);
    const id = before.id;
    if (archived && before.isDefault) {
      throw new ServiceError(
        "invalid",
        "The default board cannot be archived. Make another board the default first.",
      );
    }
    const archivedAt = archived ? ctx.now().toISOString() : null;
    if (before.archivedAt === archivedAt) return before;
    ctx.db
      .update(B)
      .set({
        archivedAt,
        updatedAt: ctx.now().toISOString(),
        ...(archived ? {} : { position: nextBoardPosition(ctx) }),
      })
      .where(eq(B.id, id))
      .run();
    const after = requireBoard(ctx, id);
    const changes = diff(before, after);
    emitChange(ctx, {
      entity: "board",
      id,
      boardId: id,
      action: archived ? "archived" : "unarchived",
    });
    logActivity(ctx, {
      boardId: id,
      action: archived ? "board.archived" : "board.unarchived",
      details: { changes },
    });
    return after;
  });
}

/** Soft-deletes a board with its stages, tasks and comments (one trash batch). */
export function deleteBoard(ctx: Ctx, idOrKey: string): boolean {
  return tx(ctx, () => {
    const board = requireBoard(ctx, idOrKey);
    const id = board.id;
    const deleted = softDelete(ctx, "board", id);
    if (deleted) logActivity(ctx, { boardId: id, action: "board.deleted" });
    return deleted;
  });
}

export function restoreBoard(ctx: Ctx, idOrKey: string) {
  const id = resolveBoardId(ctx, idOrKey) ?? idOrKey;
  return restoreBatch(ctx, batchIdOf("board", id));
}
