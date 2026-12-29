import { randomBytes, randomUUID } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { apiTokens, users, workspaceMembers } from "@taskboard/database/schema";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { ServiceError } from "./errors";
import { hashToken } from "./hash";
import { canManageMember, manageableRoles, type UserRole } from "./roles";
import {
  defaultRequestScope,
  type RequestScope,
  type RequestScopeOptions,
  type StoredWorkspace,
} from "./timezone";
import { platformTransaction } from "./transaction";
import { actorOf, assertCanManageMember, lockUsers, touchUserActivity } from "./users";

const TOKEN_PREFIX = "tb_";
const PREFIX_LENGTH = 8;
/** lastUsedAt is a display hint; writing it on every request would be wasted work. */
const LAST_USED_THROTTLE_MS = 60_000;

export type ApiTokenRecord = Omit<typeof apiTokens.$inferSelect, "tokenHash" | "workspaceId">;
export type ListedApiToken = ApiTokenRecord & { username: string };

/** Mints an API token for one workspace the account is in. The raw token is returned once; only its SHA-256 hash is stored. */
export async function createApiToken(
  db: Db,
  { userId, workspaceId }: { userId: string; workspaceId: string },
  name: string,
  now: Date,
): Promise<{ token: string; record: ApiTokenRecord }> {
  const trimmed = name.trim();
  if (!trimmed) throw new ServiceError("invalid", "token name is required");
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  const prefix = token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + PREFIX_LENGTH);
  const createdAt = now.toISOString();

  try {
    const record = await platformTransaction(db, async (tx) => {
      const locked = await lockUsers(tx, [userId]);
      const owner = locked.get(userId);
      if (!owner) throw new ServiceError("not_found", "user not found");
      if (owner.disabledAt !== null) {
        throw new ServiceError("forbidden", "That account is disabled");
      }
      const [member] = await tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
        .limit(1);
      if (!member) throw new ServiceError("not_found", "That account is not in the workspace");
      const [duplicate] = await tx
        .select({ id: apiTokens.id })
        .from(apiTokens)
        .where(
          and(
            eq(apiTokens.workspaceId, workspaceId),
            eq(apiTokens.userId, userId),
            eq(apiTokens.name, trimmed),
            isNull(apiTokens.revokedAt),
          ),
        )
        .limit(1);
      if (duplicate) {
        throw new ServiceError("conflict", `A token named "${trimmed}" already exists`);
      }
      await tx.insert(apiTokens).values({
        workspaceId,
        id,
        userId,
        name: trimmed,
        tokenHash: hashToken(token),
        prefix,
        createdAt,
      });
      return { id, userId, name: trimmed, prefix, lastUsedAt: null, createdAt, revokedAt: null };
    });
    return { token, record };
  } catch (err) {
    if (dbErrorCode(err) === "23505" && dbErrorConstraint(err) === "api_tokens_active_name_unique") {
      throw new ServiceError("conflict", `A token named "${trimmed}" already exists`);
    }
    throw err;
  }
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

/** Lists the keys an owner (all) or admin (own and members') may manage, with owner usernames. */
export async function listAllApiTokens(
  db: Db,
  actorId: string,
  opts: { includeRevoked?: boolean } = {},
): Promise<ListedApiToken[]> {
  return await platformTransaction(db, async (tx) => {
    const txDb = tx as unknown as Db;
    const locked = await lockUsers(txDb, [actorId]);
    const actor = actorOf(locked, actorId);
    if (!canManageMember(actor.role, "member")) {
      throw new ServiceError("forbidden", "Only an admin can do that");
    }
    const managedRoles = manageableRoles(actor.role);
    const visible = managedRoles.length
      ? or(eq(apiTokens.userId, actor.id), inArray(users.role, managedRoles))
      : eq(apiTokens.userId, actor.id);
    const filters = [
      ...(visible ? [visible] : []),
      ...(opts.includeRevoked ? [] : [isNull(apiTokens.revokedAt)]),
    ];
    const query = tx
      .select({
        id: apiTokens.id,
        userId: apiTokens.userId,
        username: users.username,
        name: apiTokens.name,
        prefix: apiTokens.prefix,
        lastUsedAt: apiTokens.lastUsedAt,
        createdAt: apiTokens.createdAt,
        revokedAt: apiTokens.revokedAt,
      })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId));
    return await (filters.length ? query.where(and(...filters)) : query).orderBy(desc(apiTokens.createdAt));
  });
}

/** Whether a token row is still active (exists, not revoked and its owner is enabled). */
export async function isApiTokenActive(db: Db, id: string): Promise<boolean> {
  const [row] = await db
    .select({ revokedAt: apiTokens.revokedAt, disabledAt: users.disabledAt })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.id, id))
    .limit(1);
  return Boolean(row) && row?.revokedAt === null && row?.disabledAt === null;
}

/** Revokes an actor's own key or one belonging to an account below them. */
export async function revokeAnyApiToken(
  db: Db,
  actorId: string,
  id: string,
  now: Date,
): Promise<{ revoked: boolean; ownerId: string | null; ownerRole: UserRole | null }> {
  return await platformTransaction(db, async (tx) => {
    const txDb = tx as unknown as Db;
    const [peek] = await tx
      .select({ userId: apiTokens.userId })
      .from(apiTokens)
      .where(eq(apiTokens.id, id))
      .limit(1);
    if (!peek) return { revoked: false, ownerId: null, ownerRole: null };
    const locked = await lockUsers(txDb, [actorId, peek.userId]);
    const actor = actorOf(locked, actorId);
    const owner = locked.get(peek.userId);
    if (!owner) throw new ServiceError("forbidden", "Only an admin can do that");
    if (actor.id !== peek.userId) assertCanManageMember(actor, owner.role);
    const result = await tx
      .update(apiTokens)
      .set({ revokedAt: now.toISOString() })
      .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)));
    return { revoked: (result.rowCount ?? 0) > 0, ownerId: peek.userId, ownerRole: owner.role };
  });
}

/**
 * Looks a raw token up by hash through the unique index and rejects revoked tokens and tokens of
 * disabled accounts. Touches lastUsedAt at most once a minute.
 */
export async function verifyApiToken(
  db: Db,
  raw: string,
  now: Date,
  opts: RequestScopeOptions = {},
): Promise<(ApiTokenRecord & RequestScope) | null> {
  const scopeCols = opts.scopeSql?.(apiTokens.userId, apiTokens.workspaceId);
  const [row] = await db
    .select({
      token: apiTokens,
      disabledAt: users.disabledAt,
      lastActiveAt: users.lastActiveAt,
      personalTimezone: scopeCols?.personal ?? sql<string | null>`null`,
      workspace: scopeCols?.workspace ?? sql<StoredWorkspace | null>`null`,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashToken(raw)))
    .limit(1);
  if (!row || row.token.revokedAt !== null || row.disabledAt !== null) return null;

  const token = row.token;
  const scope = (opts.parseScope ?? defaultRequestScope)(row.personalTimezone, row.workspace);
  await touchUserActivity(db, token.userId, now, row.lastActiveAt);
  const nowMs = now.getTime();
  const lastUsedMs = token.lastUsedAt ? Date.parse(token.lastUsedAt) : Number.NaN;
  let lastUsedAt = token.lastUsedAt;
  if (Number.isNaN(lastUsedMs) || nowMs - lastUsedMs >= LAST_USED_THROTTLE_MS) {
    lastUsedAt = now.toISOString();
    await db.update(apiTokens).set({ lastUsedAt }).where(eq(apiTokens.id, token.id));
  }

  return {
    id: token.id,
    userId: token.userId,
    name: token.name,
    prefix: token.prefix,
    lastUsedAt,
    createdAt: token.createdAt,
    revokedAt: token.revokedAt,
    ...scope,
  };
}
