import { createHash } from "node:crypto";
import type { Db } from "@taskboard/database";
import { serverIdempotencyKeys } from "@taskboard/database/schema";
import { and, eq, lt, sql } from "drizzle-orm";
import { ServiceError } from "./errors";
import { platformTransaction } from "./transaction";

const K = serverIdempotencyKeys;
const DAY_MS = 86_400_000;
const KEEP_DAYS = 7;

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

/** SHA-256 of a request, with object keys sorted so the same body always hashes alike. */
export function requestHashOf(kind: string, request: unknown): string {
  return createHash("sha256")
    .update(`${kind}\n${canonical(request)}`)
    .digest("hex");
}

export function idempotencyConflict(): ServiceError {
  return new ServiceError("idempotency_conflict", "Idempotency-Key was already used for a different request");
}

export function idempotencyGone(): ServiceError {
  return new ServiceError("idempotency_gone", "The original request is no longer available");
}

/**
 * Runs a create that belongs to no workspace once per person and key, together with the row that
 * remembers it. `again` gets the id of the first result: it returns that, or for a link, whose secret
 * is shown only once, replaces it. A repeat that arrives early waits for the first one to finish.
 */
export async function onceOnServer<T extends { id: string }>(
  db: Db,
  opts: {
    userId: string;
    key: string | undefined;
    kind: "account" | "reset_link" | "workspace";
    /** What makes two requests the same. Never put a password or other secret in it. */
    request: unknown;
    now: Date;
  },
  create: (db: Db) => Promise<T>,
  again: (db: Db, id: string) => Promise<T | null>,
): Promise<T> {
  const { key, kind, userId: actor } = opts;
  if (key === undefined) return await create(db);
  const requestHash = requestHashOf(kind, opts.request);
  return await platformTransaction(db, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`server idempotency key\n${actor}\n${key}`}, 0))`,
    );
    const which = and(eq(K.actor, actor), eq(K.key, key));
    const [existing] = await tx.select().from(K).where(which).limit(1);
    if (existing) {
      if (existing.kind !== kind || existing.requestHash !== requestHash) throw idempotencyConflict();
      const found = await again(tx, existing.rowId);
      if (!found) throw idempotencyGone();
      if (found.id !== existing.rowId) await tx.update(K).set({ rowId: found.id }).where(which);
      return found;
    }
    const created = await create(tx);
    const createdAt = opts.now.toISOString();
    await tx.insert(K).values({ actor, key, kind, rowId: created.id, requestHash, createdAt });
    return created;
  });
}

/** Removes records of creates older than a week. */
export async function purgeServerIdempotencyKeys(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString();
  return (await db.delete(K).where(lt(K.createdAt, cutoff))).rowCount ?? 0;
}
