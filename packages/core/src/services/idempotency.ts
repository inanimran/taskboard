import { createHash } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, sql } from "drizzle-orm";
import { type Ctx, tx } from "../ctx";

const K = schema.idempotencyKeys;
const DAY_MS = 86_400_000;

export type IdempotencyKind = "board" | "task" | "comment";

export type IdempotencyOptions = {
  key: string;
  kind: IdempotencyKind;
  request: unknown;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** SHA-256 of the request, with object keys sorted so the same body always hashes alike. */
export function idempotencyHash(kind: IdempotencyKind, request: unknown): string {
  return createHash("sha256")
    .update(`${kind}\n${canonical(request)}`)
    .digest("hex");
}

function replay<T>(
  existing: typeof K.$inferSelect,
  kind: IdempotencyKind,
  requestHash: string,
  read: (id: string) => T | null,
): T {
  if (existing.kind !== kind || existing.requestHash !== requestHash) {
    throw new ServiceError(
      "idempotency_conflict",
      "Idempotency-Key was already used for a different request",
    );
  }
  const row = read(existing.rowId);
  if (!row) {
    throw new ServiceError("idempotency_gone", "The original request is no longer available");
  }
  return row;
}

const scopeOf = (ctx: Ctx): string => ctx.idempotencyScope ?? ctx.actor;

function findKey(ctx: Ctx, key: string): typeof K.$inferSelect | undefined {
  return ctx.db
    .select()
    .from(K)
    .where(and(eq(K.actor, scopeOf(ctx)), eq(K.key, key)))
    .get();
}

function isKeyConflict(err: unknown): boolean {
  const code = (err as { code?: unknown } | undefined)?.code;
  return (
    typeof code === "string" &&
    code.startsWith("SQLITE_CONSTRAINT") &&
    err instanceof Error &&
    err.message.includes("idempotency_keys")
  );
}

/**
 * Runs a create once per scope and key, in one transaction with the key row. A repeat with the same
 * request returns the original row as it is now, or fails with a conflict if the request differs or
 * the row is gone from normal reads. A failed first attempt rolls back and leaves the key unused.
 */
export function withIdempotency<T extends { id: string }>(
  ctx: Ctx,
  opts: IdempotencyOptions,
  create: () => T,
  read: (id: string) => T | null,
): T {
  const requestHash = idempotencyHash(opts.kind, opts.request);
  try {
    return tx(ctx, () => {
      const existing = findKey(ctx, opts.key);
      if (existing) return replay(existing, opts.kind, requestHash, read);
      const created = create();
      ctx.db
        .insert(K)
        .values({
          actor: scopeOf(ctx),
          key: opts.key,
          kind: opts.kind,
          rowId: created.id,
          requestHash,
          createdAt: ctx.now().toISOString(),
        })
        .run();
      return created;
    });
  } catch (err) {
    if (!isKeyConflict(err)) throw err;
    const existing = findKey(ctx, opts.key);
    if (!existing) throw err;
    return replay(existing, opts.kind, requestHash, read);
  }
}

/** Removes idempotency records older than the retention window (default 7 days). */
export function purgeIdempotencyKeys(ctx: Ctx, olderThanDays = 7): number {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MS).toISOString();
  return ctx.db.delete(K).where(sql`${K.createdAt} < ${cutoff}`).run().changes;
}
