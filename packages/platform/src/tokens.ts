import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { apiTokens } from "@taskboard/database/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { ServiceError } from "./errors";

const TOKEN_PREFIX = "tb_";
const PREFIX_LENGTH = 8;
/** lastUsedAt is a display hint; writing it on every request would be wasted work. */
const LAST_USED_THROTTLE_MS = 60_000;

export type ApiTokenRecord = Omit<typeof apiTokens.$inferSelect, "tokenHash">;

/** SHA-256 hex of a raw secret; tokens are stored and looked up by this hash only. */
function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Mints an API token. The raw token is returned once; only its SHA-256 hash is stored. */
export async function createApiToken(
  db: Db,
  userId: string,
  name: string,
  now: Date,
): Promise<{ token: string; record: ApiTokenRecord }> {
  const trimmed = name.trim();
  if (!trimmed) throw new ServiceError("invalid", "token name is required");
  const [duplicate] = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), eq(apiTokens.name, trimmed), isNull(apiTokens.revokedAt)))
    .limit(1);
  if (duplicate) {
    throw new ServiceError("conflict", `A token named "${trimmed}" already exists`);
  }

  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  const prefix = token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + PREFIX_LENGTH);
  const createdAt = now.toISOString();

  try {
    await db.insert(apiTokens).values({
      id,
      userId,
      name: trimmed,
      tokenHash: hashToken(token),
      prefix,
      createdAt,
    });
  } catch (err) {
    if (dbErrorCode(err) === "23505" && dbErrorConstraint(err) === "api_tokens_active_name_unique") {
      throw new ServiceError("conflict", `A token named "${trimmed}" already exists`);
    }
    throw err;
  }

  return {
    token,
    record: { id, userId, name: trimmed, prefix, lastUsedAt: null, createdAt, revokedAt: null },
  };
}

/** Lists tokens newest first, without their hashes; revoked tokens only when asked. */
export async function listApiTokens(
  db: Db,
  userId: string,
  opts: { includeRevoked?: boolean } = {},
): Promise<ApiTokenRecord[]> {
  const query = db
    .select({
      id: apiTokens.id,
      userId: apiTokens.userId,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      lastUsedAt: apiTokens.lastUsedAt,
      createdAt: apiTokens.createdAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens);
  return await (opts.includeRevoked
    ? query.where(eq(apiTokens.userId, userId))
    : query.where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
  ).orderBy(desc(apiTokens.createdAt));
}

/** Whether a token row is still active (exists and is not revoked). */
export async function isApiTokenActive(db: Db, id: string): Promise<boolean> {
  const [row] = await db
    .select({ revokedAt: apiTokens.revokedAt })
    .from(apiTokens)
    .where(eq(apiTokens.id, id))
    .limit(1);
  return Boolean(row) && row?.revokedAt === null;
}

/** Revokes an active token. Revoking twice is a no-op and keeps the first revocation timestamp. */
export async function revokeApiToken(db: Db, userId: string, id: string, now: Date): Promise<boolean> {
  const result = await db
    .update(apiTokens)
    .set({ revokedAt: now.toISOString() })
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
  return (result.rowCount ?? 0) > 0;
}

/**
 * Looks a raw token up by hash through the unique index and rejects revoked tokens. Touches
 * lastUsedAt at most once a minute.
 */
export async function verifyApiToken(db: Db, raw: string, now: Date): Promise<ApiTokenRecord | null> {
  const [row] = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, hashToken(raw)))
    .limit(1);
  if (!row || row.revokedAt !== null) return null;

  const nowMs = now.getTime();
  const lastUsedMs = row.lastUsedAt ? Date.parse(row.lastUsedAt) : Number.NaN;
  let lastUsedAt = row.lastUsedAt;
  if (Number.isNaN(lastUsedMs) || nowMs - lastUsedMs >= LAST_USED_THROTTLE_MS) {
    lastUsedAt = now.toISOString();
    await db.update(apiTokens).set({ lastUsedAt }).where(eq(apiTokens.id, row.id));
  }

  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    prefix: row.prefix,
    lastUsedAt,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
  };
}
