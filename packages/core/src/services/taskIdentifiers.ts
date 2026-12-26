import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";

/** A suggested key that no board holds and no board ever retired; collisions gain a digit (WEB, WEB2, ...). */
export function uniqueBoardKey(ctx: Ctx, base: string): string {
  if (boardKeyAvailable(ctx, base)) return base;
  for (let n = 2; n < 10_000; n++) {
    const suffix = String(n);
    const candidate = `${base.slice(0, Math.max(1, 5 - suffix.length))}${suffix}`;
    if (boardKeyAvailable(ctx, candidate)) return candidate;
  }
  throw new ServiceError("conflict", "key: could not derive an unused board key from that name");
}

function boardKeyAvailable(ctx: Ctx, key: string): boolean {
  return !boardKeyTaken(ctx, key) && retiredBoardKeyOwner(ctx, key) === null;
}

/** Case-insensitive: writers store uppercase, but lookups never trust that. */
export function boardKeyTaken(ctx: Ctx, key: string, exceptBoardId?: string): boolean {
  const row = ctx.db
    .select({ id: schema.boards.id })
    .from(schema.boards)
    .where(
      exceptBoardId
        ? and(sql`upper(${schema.boards.key}) = ${key.toUpperCase()}`, ne(schema.boards.id, exceptBoardId))
        : sql`upper(${schema.boards.key}) = ${key.toUpperCase()}`,
    )
    .get();
  return Boolean(row);
}

/** The board that retired `key` (case-insensitive), or null when no board ever used it. */
export function retiredBoardKeyOwner(ctx: Ctx, key: string): string | null {
  const row = ctx.db
    .select({ boardId: schema.retiredBoardKeys.boardId })
    .from(schema.retiredBoardKeys)
    .where(sql`upper(${schema.retiredBoardKeys.key}) = ${key.toUpperCase()}`)
    .get();
  return row?.boardId ?? null;
}

/** Records that a board used `key`, so no other board can ever be given it. Idempotent. */
export function retireBoardKey(ctx: Ctx, key: string, boardId: string): void {
  ctx.db
    .insert(schema.retiredBoardKeys)
    .values({ key: key.toUpperCase(), boardId, retiredAt: ctx.now().toISOString() })
    .onConflictDoNothing()
    .run();
}

/**
 * Throws when a board cannot take `key`: another board (live or trashed) holds it, or another board
 * used it before. `boardId` is the board being renamed; a rename back to its own old key is allowed.
 */
export function assertBoardKeyFree(ctx: Ctx, key: string, boardId?: string): void {
  if (boardKeyTaken(ctx, key, boardId)) {
    throw new ServiceError("conflict", `key: another board already uses ${key}`);
  }
  const owner = retiredBoardKeyOwner(ctx, key);
  if (owner !== null && owner !== boardId) {
    throw new ServiceError("conflict", `key: ${key} was used by another board`);
  }
}

/** The board a key names today, or the board that retired it. Case-insensitive. */
export function resolveBoardIdForKey(ctx: Ctx, key: string): string | null {
  const normalized = key.toUpperCase();
  const board = ctx.db
    .select({ id: schema.boards.id })
    .from(schema.boards)
    .where(sql`upper(${schema.boards.key}) = ${normalized}`)
    .get();
  if (board) return board.id;
  return retiredBoardKeyOwner(ctx, normalized);
}

/**
 * Takes the next number on a board. The counter bump and read are one statement, so concurrent
 * creates never receive the same number; a rolled-back transaction leaves the counter untouched.
 */
export function allocateTaskNumber(ctx: Ctx, boardId: string): number {
  const row = ctx.db
    .update(schema.boards)
    .set({ nextTaskNumber: sql`${schema.boards.nextTaskNumber} + 1` })
    .where(eq(schema.boards.id, boardId))
    .returning({ next: schema.boards.nextTaskNumber })
    .get();
  if (!row) throw new ServiceError("not_found", "Board not found");
  return row.next - 1;
}

/** Board keys for a set of task rows, so a list reads every key once instead of per task. */
export function boardKeysFor(ctx: Ctx, boardIds: string[]): Map<string, string> {
  const ids = [...new Set(boardIds)];
  if (!ids.length) return new Map();
  const rows = ctx.db
    .select({ id: schema.boards.id, key: schema.boards.key })
    .from(schema.boards)
    .where(inArray(schema.boards.id, ids))
    .all();
  return new Map(rows.map((row) => [row.id, row.key]));
}
