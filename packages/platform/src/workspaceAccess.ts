import type { Db } from "@taskboard/database";
import { apiTokens, type UserRole, users, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { lockAccessChange } from "./accessLocks";
import { ServiceError } from "./errors";
import { canManageAccount } from "./roles";
import { actorOf, lockUsers, type User } from "./users";

/**
 * Everything that decides who may do what in a workspace locks in one order: the access locks of
 * `accessLocks.ts` when access ends, accounts by id, then
 * the workspace row, then links and keys. Turning an account off starts with the same account locks,
 * so a removal, a new link, a new key and a role change never see each other half done.
 */

export type WorkspaceRow = typeof workspaces.$inferSelect;

/** The one answer for a workspace that does not exist and for one the caller is not in. */
export function workspaceNotFound(): ServiceError {
  return new ServiceError("not_found", "Workspace not found");
}

/** The one answer for an account that does not exist and for one outside the workspace. */
export function personNotFound(): ServiceError {
  return new ServiceError("not_found", "That person is not in this workspace");
}

export function workspaceArchived(): ServiceError {
  return new ServiceError("workspace_archived", "This workspace is archived");
}

/** The roles these accounts have in the workspace; somebody who is not in it is left out. */
export async function rolesIn(
  db: Db,
  workspaceId: string,
  userIds: readonly string[],
): Promise<Map<string, UserRole>> {
  if (!userIds.length) return new Map();
  const rows = await db
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.userId, [...userIds])),
    );
  return new Map(rows.map((row) => [row.userId, row.role]));
}

export async function ownerIdOf(db: Db, workspaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")))
    .limit(1);
  return row?.userId ?? null;
}

/**
 * `share` keeps the workspace from being archived or changing its owner meanwhile; `change` is for
 * doing one of those. Neither holds up work on tasks.
 */
export async function lockWorkspace(
  db: Db,
  workspaceId: string,
  mode: "share" | "change",
): Promise<WorkspaceRow | null> {
  const [row] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1)
    .for(mode === "share" ? "share" : "no key update");
  return row ?? null;
}

export type LockedAccess = {
  workspace: WorkspaceRow;
  actor: User;
  actorRole: UserRole;
  /** The other person's account and role, when they are in the workspace. */
  target: { user: User; role: UserRole } | null;
};

/**
 * Locks a workspace for a change by one of its members, and reads the roles as they are now. `ends`
 * names whose access the change ends or lowers; it then waits for the writes they already started.
 */
export async function lockAccess(
  db: Db,
  input: { workspaceId: string; actorId: string; targetId?: string },
  opts: { mode?: "share" | "change"; archived?: boolean; ends?: "actor" | "target" | "workspace" } = {},
): Promise<LockedAccess> {
  const { workspaceId, actorId, targetId } = input;
  // Somebody else's account is not even locked, so its existence cannot be told from the time it takes.
  const known =
    targetId !== undefined && (await rolesIn(db, workspaceId, [targetId])).has(targetId) ? targetId : null;
  if (opts.ends === "workspace") await lockAccessChange(db, { workspaceId });
  else if (opts.ends === "actor") await lockAccessChange(db, { userIds: [actorId] });
  else if (opts.ends && known !== null) await lockAccessChange(db, { userIds: [known] });
  const locked = await lockUsers(db, known === null ? [actorId] : [actorId, known]);
  const actor = actorOf(locked, actorId);
  const workspace = await lockWorkspace(db, workspaceId, opts.mode ?? "share");
  const roles = await rolesIn(db, workspaceId, known === null ? [actorId] : [actorId, known]);
  const actorRole = roles.get(actorId);
  if (!workspace || !actorRole) throw workspaceNotFound();
  if (workspace.archivedAt !== null && !opts.archived) throw workspaceArchived();
  const user = known === null ? undefined : locked.get(known);
  const role = known === null ? undefined : roles.get(known);
  return { workspace, actor, actorRole, target: user && role ? { user, role } : null };
}

/** Somebody who may manage accounts on the server, which says nothing about any workspace. */
export function assertServerManager(actor: User): void {
  if (!canManageAccount(actor.role, "member")) {
    throw new ServiceError("forbidden", "Only the server's owner or an admin can do that");
  }
}

/** The role of an enabled account in a workspace that is not archived, or null when it has no access. */
export async function activeRoleIn(db: Db, workspaceId: string, userId: string): Promise<UserRole | null> {
  const [row] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, userId),
        isNull(users.disabledAt),
        isNull(workspaces.archivedAt),
      ),
    )
    .limit(1);
  return row?.role ?? null;
}

/** What has to hold for a key to work, next to not being revoked. Joins its owner and workspace. */
export const usableKeyJoins = {
  owner: eq(users.id, apiTokens.userId),
  member: and(
    eq(workspaceMembers.workspaceId, apiTokens.workspaceId),
    eq(workspaceMembers.userId, apiTokens.userId),
  ),
  workspace: and(eq(workspaces.id, apiTokens.workspaceId), isNull(workspaces.archivedAt)),
};
