import { randomBytes, randomUUID } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { apiTokens, users, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { ServiceError } from "./errors";
import { hashToken } from "./hash";
import { manageableRoles, type UserRole } from "./roles";
import {
  defaultRequestScope,
  type RequestScope,
  type RequestScopeOptions,
  type StoredWorkspace,
} from "./timezone";
import { platformTransaction } from "./transaction";
import { assertCanManageMember, lockUsers, touchUserActivity } from "./users";
import {
  lockAccess,
  lockWorkspace,
  rolesIn,
  usableKeyJoins,
  workspaceArchived,
  workspaceNotFound,
} from "./workspaceAccess";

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
      const workspace = await lockWorkspace(tx, workspaceId, "share");
      if (!workspace || !(await rolesIn(tx, workspaceId, [userId])).has(userId)) throw workspaceNotFound();
      if (workspace.archivedAt !== null) throw workspaceArchived();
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

const tokenColumns = {
  id: apiTokens.id,
  userId: apiTokens.userId,
  name: apiTokens.name,
  prefix: apiTokens.prefix,
  lastUsedAt: apiTokens.lastUsedAt,
  createdAt: apiTokens.createdAt,
  revokedAt: apiTokens.revokedAt,
};

/** Somebody's own keys in one workspace, newest first; revoked ones only when asked. */
export async function listApiTokens(
  db: Db,
  { userId, workspaceId }: { userId: string; workspaceId: string },
  opts: { includeRevoked?: boolean } = {},
): Promise<ApiTokenRecord[]> {
  return await db
    .select(tokenColumns)
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.workspaceId, workspaceId),
        eq(apiTokens.userId, userId),
        opts.includeRevoked ? undefined : isNull(apiTokens.revokedAt),
      ),
    )
    .orderBy(desc(apiTokens.createdAt));
}

/**
 * The keys in a workspace that its owner or an admin may manage: their own and those of the people
 * below them, with whose they are. Keys of somebody who left stopped with the membership.
 */
export async function listAllApiTokens(
  db: Db,
  { actorId, workspaceId }: { actorId: string; workspaceId: string },
  opts: { includeRevoked?: boolean } = {},
): Promise<ListedApiToken[]> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole } = await lockAccess(tx, { workspaceId, actorId });
    assertCanManageMember(actorRole, "member");
    return await tx
      .select({ ...tokenColumns, username: users.username })
      .from(apiTokens)
      .innerJoin(users, usableKeyJoins.owner)
      .innerJoin(workspaceMembers, usableKeyJoins.member)
      .where(
        and(
          eq(apiTokens.workspaceId, workspaceId),
          or(eq(apiTokens.userId, actorId), inArray(workspaceMembers.role, manageableRoles(actorRole))),
          opts.includeRevoked ? undefined : isNull(apiTokens.revokedAt),
        ),
      )
      .orderBy(desc(apiTokens.createdAt));
  });
}

/** Whether a key still works: not revoked, and its owner is an enabled member of an active workspace. */
export async function isApiTokenActive(
  db: Db,
  { workspaceId, id }: { workspaceId: string; id: string },
): Promise<boolean> {
  const [row] = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .innerJoin(users, usableKeyJoins.owner)
    .innerJoin(workspaceMembers, usableKeyJoins.member)
    .innerJoin(workspaces, usableKeyJoins.workspace)
    .where(
      and(
        eq(apiTokens.workspaceId, workspaceId),
        eq(apiTokens.id, id),
        isNull(apiTokens.revokedAt),
        isNull(users.disabledAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Revokes a key in the workspace: the actor's own, or one of somebody below them there. */
export async function revokeAnyApiToken(
  db: Db,
  { actorId, workspaceId, id }: { actorId: string; workspaceId: string; id: string },
  now: Date,
): Promise<{ revoked: boolean; ownerId: string | null; ownerRole: UserRole | null }> {
  return await platformTransaction(db, async (tx) => {
    const which = and(eq(apiTokens.workspaceId, workspaceId), eq(apiTokens.id, id));
    const [peek] = await tx.select({ userId: apiTokens.userId }).from(apiTokens).where(which).limit(1);
    const access = { workspaceId, actorId, ...(peek ? { targetId: peek.userId } : {}) };
    const { actorRole, target } = await lockAccess(tx, access, { ends: "target" });
    // A key of somebody who left is gone for good, the same as one that never was.
    if (!peek || !target) return { revoked: false, ownerId: null, ownerRole: null };
    if (actorId !== peek.userId) assertCanManageMember(actorRole, target.role);
    const result = await tx
      .update(apiTokens)
      .set({ revokedAt: now.toISOString() })
      .where(and(which, isNull(apiTokens.revokedAt)));
    return { revoked: (result.rowCount ?? 0) > 0, ownerId: peek.userId, ownerRole: target.role };
  });
}

/**
 * Looks a raw token up by hash through the unique index. A key works only while its owner is an
 * enabled member of its workspace and that is not archived. Touches lastUsedAt at most once a minute.
 */
export async function verifyApiToken(
  db: Db,
  raw: string,
  now: Date,
  opts: RequestScopeOptions = {},
): Promise<(ApiTokenRecord & { workspaceId: string } & RequestScope) | null> {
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
    .innerJoin(users, usableKeyJoins.owner)
    .innerJoin(workspaceMembers, usableKeyJoins.member)
    .innerJoin(workspaces, usableKeyJoins.workspace)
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
    workspaceId: token.workspaceId,
    userId: token.userId,
    name: token.name,
    prefix: token.prefix,
    lastUsedAt,
    createdAt: token.createdAt,
    revokedAt: token.revokedAt,
    ...scope,
  };
}
