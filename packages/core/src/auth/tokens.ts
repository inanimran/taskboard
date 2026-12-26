import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import { apiTokens } from "@taskboard/database/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { ServiceError } from "../errors";

const TOKEN_PREFIX = "tb_";
const PREFIX_LENGTH = 8;
/** lastUsedAt is a display hint; writing it on every request contends with SQLite's single writer. */
const LAST_USED_THROTTLE_MS = 60_000;

export type ApiTokenRecord = Omit<typeof apiTokens.$inferSelect, "tokenHash">;

/** SHA-256 hex of a raw secret; tokens are stored and looked up by this hash only. */
function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Mints an API token. The raw token is returned once; only its SHA-256 hash is stored. */
export function createApiToken(db: Db, name: string, now: Date): { token: string; record: ApiTokenRecord } {
  const trimmed = name.trim();
  if (!trimmed) throw new ServiceError("invalid", "token name is required");
  const duplicate = db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.name, trimmed), isNull(apiTokens.revokedAt)))
    .get();
  if (duplicate) {
    throw new ServiceError("conflict", `A token named "${trimmed}" already exists`);
  }

  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  const prefix = token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + PREFIX_LENGTH);
  const createdAt = now.toISOString();

  db.insert(apiTokens)
    .values({
      id,
      name: trimmed,
      tokenHash: hashToken(token),
      prefix,
      createdAt,
    })
    .run();

  return {
    token,
    record: { id, name: trimmed, prefix, lastUsedAt: null, createdAt, revokedAt: null },
  };
}

/** Lists tokens newest first, without their hashes; revoked tokens only when asked. */
export function listApiTokens(db: Db, opts: { includeRevoked?: boolean } = {}): ApiTokenRecord[] {
  const query = db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      lastUsedAt: apiTokens.lastUsedAt,
      createdAt: apiTokens.createdAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens);
  return (opts.includeRevoked ? query : query.where(isNull(apiTokens.revokedAt)))
    .orderBy(desc(apiTokens.createdAt))
    .all();
}

/** Whether a token row is still active (exists and is not revoked). */
export function isApiTokenActive(db: Db, id: string): boolean {
  const row = db.select({ revokedAt: apiTokens.revokedAt }).from(apiTokens).where(eq(apiTokens.id, id)).get();
  return Boolean(row) && row?.revokedAt === null;
}

/** Revokes an active token. Revoking twice is a no-op and keeps the first revocation timestamp. */
export function revokeApiToken(db: Db, id: string, now: Date): boolean {
  const result = db
    .update(apiTokens)
    .set({ revokedAt: now.toISOString() })
    .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
    .run();
  return result.changes > 0;
}

/**
 * Looks a raw token up by hash through the unique index and rejects revoked tokens. Touches
 * lastUsedAt at most once a minute.
 */
export function verifyApiToken(db: Db, raw: string, now: Date): ApiTokenRecord | null {
  const row = db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, hashToken(raw)))
    .get();
  if (!row || row.revokedAt !== null) return null;

  const nowMs = now.getTime();
  const lastUsedMs = row.lastUsedAt ? Date.parse(row.lastUsedAt) : Number.NaN;
  let lastUsedAt = row.lastUsedAt;
  if (Number.isNaN(lastUsedMs) || nowMs - lastUsedMs >= LAST_USED_THROTTLE_MS) {
    lastUsedAt = now.toISOString();
    db.update(apiTokens).set({ lastUsedAt }).where(eq(apiTokens.id, row.id)).run();
  }

  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    lastUsedAt,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
  };
}
