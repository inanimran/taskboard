import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";

/** A suggested key that no board holds and no board ever retired; collisions gain a digit (WEB, WEB2, ...). */
export async function uniqueBoardKey(ctx: Ctx, base: string): Promise<string> {
  if (await boardKeyAvailable(ctx, base)) return base;
  for (let n = 2; n < 10_000; n++) {
    const suffix = String(n);
    const candidate = `${base.slice(0, Math.max(1, 5 - suffix.length))}${suffix}`;
    if (await boardKeyAvailable(ctx, candidate)) return candidate;
  }
  throw new ServiceError("conflict", "key: could not derive an unused board key from that name");
}

async function boardKeyAvailable(ctx: Ctx, key: string): Promise<boolean> {
  return !(await boardKeyTaken(ctx, key)) && (await retiredBoardKeyOwner(ctx, key)) === null;
}

/** Case-insensitive: writers store uppercase, but lookups never trust that. */
export async function boardKeyTaken(ctx: Ctx, key: string, exceptBoardId?: string): Promise<boolean> {
  const [row] = await ctx.ws
    .select({ id: schema.boards.id })
    .from(schema.boards)
    .where(
      exceptBoardId
        ? and(sql`lower(${schema.boards.key}) = ${key.toLowerCase()}`, ne(schema.boards.id, exceptBoardId))
        : sql`lower(${schema.boards.key}) = ${key.toLowerCase()}`,
    )
    .limit(1);
  return Boolean(row);
}

/** The board that retired `key` (case-insensitive), or null when no board ever used it. */
export async function retiredBoardKeyOwner(ctx: Ctx, key: string): Promise<string | null> {
  const [row] = await ctx.ws
    .select({ boardId: schema.retiredBoardKeys.boardId })
    .from(schema.retiredBoardKeys)
    .where(eq(schema.retiredBoardKeys.key, key.toUpperCase()))
    .limit(1);
  return row?.boardId ?? null;
}

/** Records that a board used `key`, so no other board can ever be given it. Idempotent. */
export async function retireBoardKey(ctx: Ctx, key: string, boardId: string): Promise<void> {
  await ctx.ws
    .insert(schema.retiredBoardKeys)
    .values({ key: key.toUpperCase(), boardId, retiredAt: ctx.now().toISOString() })
    .onConflictDoNothing();
}

/**
 * Throws when a board cannot take `key`: another board (live or trashed) holds it, or another board
 * used it before. `boardId` is the board being renamed; a rename back to its own old key is allowed.
 */
export async function assertBoardKeyFree(ctx: Ctx, key: string, boardId?: string): Promise<void> {
  if (await boardKeyTaken(ctx, key, boardId)) {
    throw new ServiceError("conflict", `key: another board already uses ${key}`);
  }
  const owner = await retiredBoardKeyOwner(ctx, key);
  if (owner !== null && owner !== boardId) {
    throw new ServiceError("conflict", `key: ${key} was used by another board`);
  }
}

/** The board a key names today, or the board that retired it. Case-insensitive. */
export async function resolveBoardIdForKey(ctx: Ctx, key: string): Promise<string | null> {
  const normalized = key.toUpperCase();
  const [board] = await ctx.ws
    .select({ id: schema.boards.id })
    .from(schema.boards)
    .where(sql`lower(${schema.boards.key}) = ${normalized.toLowerCase()}`)
    .limit(1);
  if (board) return board.id;
  return retiredBoardKeyOwner(ctx, normalized);
}

/**
 * Takes the next number on a board. The counter bump and read are one statement, so concurrent
 * creates never receive the same number; a rolled-back transaction leaves the counter untouched.
 */
export async function allocateTaskNumber(ctx: Ctx, boardId: string): Promise<number> {
  const [number] = await allocateTaskNumbers(ctx, boardId, 1);
  if (number === undefined) throw new ServiceError("not_found", "Board not found");
  return number;
}

/** Reserves `count` consecutive task numbers in one counter update. */
export async function allocateTaskNumbers(ctx: Ctx, boardId: string, count: number): Promise<number[]> {
  if (count <= 0) return [];
  const [row] = await ctx.ws
    .update(schema.boards)
    .set({ nextTaskNumber: sql`${schema.boards.nextTaskNumber} + ${count}` })
    .where(eq(schema.boards.id, boardId))
    .returning({ next: schema.boards.nextTaskNumber });
  if (!row) throw new ServiceError("not_found", "Board not found");
  const first = row.next - count;
  return Array.from({ length: count }, (_, index) => first + index);
}

/** Board keys for a set of task rows, so a list reads every key once instead of per task. */
export async function boardKeysFor(ctx: Ctx, boardIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(boardIds)];
  if (!ids.length) return new Map();
  const rows = await ctx.ws
    .select({ id: schema.boards.id, key: schema.boards.key })
    .from(schema.boards)
    .where(inArray(schema.boards.id, ids));
  return new Map(rows.map((row) => [row.id, row.key]));
}

/**
 * Adds the board key to rows that name a task's board. Joining the boards instead makes Postgres read
 * every task on them once a workspace is large: it cannot tell how many a board of that workspace has.
 */
export async function withBoardKeys<T extends { boardId: string }>(
  ctx: Ctx,
  rows: T[],
): Promise<(T & { key: string })[]> {
  const keys = await boardKeysFor(
    ctx,
    rows.map((row) => row.boardId),
  );
  return rows.flatMap((row) => {
    const key = keys.get(row.boardId);
    return key === undefined ? [] : [{ ...row, key }];
  });
}
