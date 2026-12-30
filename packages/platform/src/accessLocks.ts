import { createHash } from "node:crypto";
import type { Db } from "@taskboard/database";
import { apiTokens, users, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { ServiceError } from "./errors";
import { workspaceArchived, workspaceNotFound } from "./workspaceAccess";

/**
 * Puts writes and the end of somebody's access in a clear order. A write holds these locks shared, so
 * writes never wait for each other here. Whoever takes access away holds them alone: that waits for the
 * writes that already run, and every later write waits for it and then finds the access gone.
 *
 * They are advisory locks because those are granted in the order they were asked for. Row locks are
 * not: somebody who keeps writing could put off their own removal for as long as they like.
 *
 * Both sides take them before any other lock, accounts first and the workspace after them.
 */

/** The account and workspace a write works for; `userId` is null for the server's own work. */
export type WriteAccess = {
  workspaceId: string;
  userId: string | null;
  /** The API key the request came with, if any. */
  keyId?: string | undefined;
};

function lockKey(kind: "account" | "workspace", id: string): SQL {
  const digest = createHash("sha256").update(`taskboard access\n${kind}\n${id}`).digest();
  // Only digits, so that it can go into a statement without parameters.
  return sql.raw(`(${digest.readBigInt64BE(0)})::bigint`);
}

/** Has to run in the same call as nothing else that takes parameters; see `tx` in core. */
export function sharedAccessLocks({ workspaceId, userId }: WriteAccess): SQL {
  const keys = [...(userId === null ? [] : [lockKey("account", userId)]), lockKey("workspace", workspaceId)];
  return sql.join(
    keys.map((key) => sql`select pg_advisory_xact_lock_shared(${key})`),
    sql.raw("; "),
  );
}

/** Taken first by every change that ends or lowers what somebody may do; see above. */
export async function lockAccessChange(
  tx: Db,
  { userIds = [], workspaceId }: { userIds?: readonly string[]; workspaceId?: string },
): Promise<void> {
  const keys = [...new Set(userIds)].sort().map((id) => lockKey("account", id));
  if (workspaceId !== undefined) keys.push(lockKey("workspace", workspaceId));
  for (const key of keys) await tx.execute(sql`select pg_advisory_xact_lock(${key})`);
}

/** Refuses when the account, the key, the membership or the workspace no longer allows a write. */
export async function assertMayWrite(tx: Db, { workspaceId, userId, keyId }: WriteAccess): Promise<void> {
  const [row] = await tx
    .select({
      archivedAt: workspaces.archivedAt,
      disabledAt: users.disabledAt,
      role: workspaceMembers.role,
      keyId: apiTokens.id,
      keyRevokedAt: apiTokens.revokedAt,
    })
    .from(workspaces)
    .leftJoin(users, userId === null ? sql`false` : eq(users.id, userId))
    .leftJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, users.id)),
    )
    .leftJoin(
      apiTokens,
      keyId === undefined
        ? sql`false`
        : and(
            eq(apiTokens.id, keyId),
            eq(apiTokens.workspaceId, workspaces.id),
            eq(apiTokens.userId, users.id),
          ),
    )
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (keyId !== undefined && (!row?.keyId || row.keyRevokedAt !== null)) {
    throw new ServiceError("unauthorized", "Invalid or revoked API token");
  }
  if (userId !== null && row && row.disabledAt !== null) {
    throw new ServiceError("unauthorized", "Authentication required");
  }
  if (!row || (userId !== null && row.role === null)) throw workspaceNotFound();
  if (row.archivedAt !== null) throw workspaceArchived();
}
