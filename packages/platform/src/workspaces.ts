import type { Db } from "@taskboard/database";
import { ONLY_WORKSPACE_ID, type UserRole, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, eq } from "drizzle-orm";
import { ServiceError } from "./errors";

/**
 * There is one workspace for now. Everybody with an account is a member of it with the same role as
 * their account, so these run in the transaction that creates the account or changes its role.
 */

/** Creates the workspace together with the first account, which owns it. */
export async function createFirstWorkspace(db: Db, ownerId: string, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  await db.insert(workspaces).values({
    id: ONLY_WORKSPACE_ID,
    slug: "workspace",
    name: "Workspace",
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  await addWorkspaceMember(db, ownerId, "owner", now);
}

export async function addWorkspaceMember(db: Db, userId: string, role: UserRole, now: Date): Promise<void> {
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: ONLY_WORKSPACE_ID, userId, role, joinedAt: now.toISOString() });
}

export async function setWorkspaceRole(db: Db, userId: string, role: UserRole): Promise<void> {
  const result = await db
    .update(workspaceMembers)
    .set({ role })
    .where(and(eq(workspaceMembers.workspaceId, ONLY_WORKSPACE_ID), eq(workspaceMembers.userId, userId)));
  if (!result.rowCount) throw new ServiceError("not_found", "That account is not in the workspace");
}
