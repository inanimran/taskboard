import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import { type UserRole, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, asc, eq } from "drizzle-orm";
import { ServiceError } from "./errors";

/**
 * Until people can be invited to a workspace, an account works in the one it joined first and has the
 * same role there as on the server. These run in the transaction that creates the account or changes
 * its role.
 */

/** Creates the workspace that comes with the first account, which owns it. Returns its id. */
export async function createFirstWorkspace(db: Db, ownerId: string, now: Date): Promise<string> {
  const id = randomUUID();
  const nowIso = now.toISOString();
  await db
    .insert(workspaces)
    .values({ id, slug: "workspace", name: "Workspace", createdAt: nowIso, updatedAt: nowIso });
  await addWorkspaceMember(db, { workspaceId: id, userId: ownerId, role: "owner" }, now);
  return id;
}

export async function addWorkspaceMember(
  db: Db,
  member: { workspaceId: string; userId: string; role: UserRole },
  now: Date,
): Promise<void> {
  await db.insert(workspaceMembers).values({ ...member, joinedAt: now.toISOString() });
}

/** The workspace an account joined first. */
export async function firstWorkspaceOf(db: Db, userId: string): Promise<string> {
  const [member] = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaceMembers.joinedAt), asc(workspaceMembers.workspaceId))
    .limit(1);
  if (!member) throw new ServiceError("not_found", "That account is not in a workspace");
  return member.workspaceId;
}

export async function setWorkspaceRole(db: Db, userId: string, role: UserRole): Promise<void> {
  const workspaceId = await firstWorkspaceOf(db, userId);
  await db
    .update(workspaceMembers)
    .set({ role })
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
}
