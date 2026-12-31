import * as schema from "@taskboard/database/schema";
import { idempotencyConflict, idempotencyGone, requestHashOf } from "@taskboard/platform";
import { and, eq, sql } from "drizzle-orm";
import { type Ctx, tx } from "../ctx";
import { lockIdempotencyKey } from "./locks";

const K = schema.idempotencyKeys;
const DAY_MS = 86_400_000;

export type IdempotencyKind = "board" | "task" | "comment" | "stage" | "task_duplicate" | "invite" | "file";

export type IdempotencyOptions<T extends { id: string } = { id: string }> = {
  key: string;
  kind: IdempotencyKind;
  /** What makes two requests the same. Never put a password or other secret in it. */
  request: unknown;
  /**
   * For a record whose secret is shown only once (such as an invite link), a repeat with the
   * same key replaces the first record with a fresh one and points the key at it.
   */
  replace?: (ctx: Ctx, previousId: string) => Promise<T>;
};

export function idempotencyHash(kind: IdempotencyKind, request: unknown): string {
  return requestHashOf(kind, request);
}

async function replay<T extends { id: string }>(
  ctx: Ctx,
  existing: typeof K.$inferSelect,
  opts: IdempotencyOptions<T>,
  requestHash: string,
  read: (ctx: Ctx, id: string) => Promise<T | null>,
): Promise<T> {
  if (existing.kind !== opts.kind || existing.requestHash !== requestHash) {
    throw idempotencyConflict();
  }
  const row = await read(ctx, existing.rowId);
  if (!row) {
    throw idempotencyGone();
  }
  return row;
}

const scopeOf = (ctx: Ctx): string => ctx.idempotencyScope ?? ctx.actor;

async function findKey(ctx: Ctx, key: string): Promise<typeof K.$inferSelect | undefined> {
  const [row] = await ctx.ws
    .select()
    .from(K)
    .where(and(eq(K.actor, scopeOf(ctx)), eq(K.key, key)))
    .limit(1);
  return row;
}

/**
 * Runs a create once per scope and key, in one transaction with the key row. A repeat with the same
 * request returns the original row as it is now, or fails with a conflict if the request differs or
 * the row is gone from normal reads. A repeat that arrives early waits for the first one to finish.
 * A failed first attempt rolls back and leaves the key unused.
 */
export async function withIdempotency<T extends { id: string }>(
  ctx: Ctx,
  opts: IdempotencyOptions<T>,
  create: (ctx: Ctx) => Promise<T>,
  read: (ctx: Ctx, id: string) => Promise<T | null>,
): Promise<T> {
  const requestHash = idempotencyHash(opts.kind, opts.request);
  return await tx(ctx, async (ctx) => {
    await lockIdempotencyKey(ctx, scopeOf(ctx), opts.key);
    const existing = await findKey(ctx, opts.key);
    if (existing) {
      if (existing.kind !== opts.kind || existing.requestHash !== requestHash) {
        throw idempotencyConflict();
      }
      if (!opts.replace) return await replay(ctx, existing, opts, requestHash, read);
      const created = await opts.replace(ctx, existing.rowId);
      await ctx.ws
        .update(K)
        .set({ rowId: created.id })
        .where(and(eq(K.actor, scopeOf(ctx)), eq(K.key, opts.key)));
      return created;
    }
    const created = await create(ctx);
    await ctx.ws.insert(K).values({
      actor: scopeOf(ctx),
      key: opts.key,
      kind: opts.kind,
      rowId: created.id,
      requestHash,
      createdAt: ctx.now().toISOString(),
    });
    return created;
  });
}

/** Removes idempotency records older than the retention window (default 7 days). */
export async function purgeIdempotencyKeys(ctx: Ctx, olderThanDays = 7): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MS).toISOString();
  const result = await ctx.ws.delete(K).where(sql`${K.createdAt} < ${cutoff}`);
  return result.rowCount ?? 0;
}
