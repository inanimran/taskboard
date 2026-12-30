import type { Db } from "@taskboard/database";
import {
  apiTokens,
  type UserRole,
  users,
  workspaceFormerMembers,
  workspaceMembers,
} from "@taskboard/database/schema";
import { and, asc, eq, isNull } from "drizzle-orm";
import { ServiceError } from "./errors";
import { revokeInvitesBeyond } from "./invites";
import { platformTransaction } from "./transaction";
import { assertCanManageMember, userFromRow, validateRole } from "./users";
import { lockAccess, personNotFound } from "./workspaceAccess";
import type { WorkspaceActor } from "./workspaces";

export type WorkspaceMember = {
  id: string;
  username: string;
  email: string;
  /** The role in the workspace. */
  role: UserRole;
  /** The role on the server, which gives no rights in the workspace. */
  serverRole: UserRole;
  disabledAt: string | null;
  joinedAt: string;
  createdAt: string;
  lastActivityAt: string | null;
};

const memberColumns = {
  user: users,
  role: workspaceMembers.role,
  joinedAt: workspaceMembers.joinedAt,
};

function memberOf(row: {
  user: typeof users.$inferSelect;
  role: UserRole;
  joinedAt: string;
}): WorkspaceMember {
  const { id, username, email, role: serverRole, disabledAt, createdAt } = userFromRow(row.user);
  return {
    id,
    username,
    email,
    role: row.role,
    serverRole,
    disabledAt,
    joinedAt: row.joinedAt,
    createdAt,
    lastActivityAt: row.user.lastActiveAt,
  };
}

/** The people of one workspace, by when they joined. */
export async function listWorkspaceMembers(db: Db, workspaceId: string): Promise<WorkspaceMember[]> {
  const rows = await db
    .select(memberColumns)
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(workspaceMembers.joinedAt), asc(users.id));
  return rows.map(memberOf);
}

/** One person of a workspace, or null for anybody else. */
export async function getWorkspaceMember(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceMember | null> {
  const [row] = await db
    .select(memberColumns)
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  return row ? memberOf(row) : null;
}

/** Everybody in a workspace, to tell them about a change to it wherever they are. */
export async function memberIdsOf(db: Db, workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspaceId));
  return rows.map((row) => row.userId);
}

/** The workspaces an account works in, to tell their people about a change to it. */
export async function workspaceIdsOf(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId));
  return rows.map((row) => row.workspaceId);
}

/** Makes a person below the actor an admin or a member. Only the owner can make somebody an admin. */
export async function changeMemberRole(
  db: Db,
  { workspaceId, userId, role }: { workspaceId: string; userId: string; role: string },
  opts: WorkspaceActor,
): Promise<{ role: UserRole; changed: boolean }> {
  const next = validateRole(role);
  return await platformTransaction(db, async (tx) => {
    const { actorRole, target } = await lockAccess(
      tx,
      { workspaceId, actorId: opts.actorId, targetId: userId },
      { ends: "target" },
    );
    assertCanManageMember(actorRole, "member");
    if (!target) throw personNotFound();
    assertCanManageMember(actorRole, target.role);
    assertCanManageMember(actorRole, next);
    if (target.role === next) return { role: next, changed: false };
    await tx
      .update(workspaceMembers)
      .set({ role: next })
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
    await revokeInvitesBeyond(tx, { workspaceId, userId, role: next }, opts.now ?? new Date());
    return { role: next, changed: true };
  });
}

/**
 * Ends a membership: the keys in the workspace stop for good, open links the person made stop, and
 * with the membership go their stars and default board there. Tasks, comments and history stay, and
 * keep the name the person has now.
 */
async function endMembership(
  tx: Db,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  now: Date,
): Promise<void> {
  await tx
    .update(apiTokens)
    .set({ revokedAt: now.toISOString() })
    .where(
      and(eq(apiTokens.workspaceId, workspaceId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)),
    );
  await revokeInvitesBeyond(tx, { workspaceId, userId, role: null }, now);
  const [user] = await tx.select({ username: users.username }).from(users).where(eq(users.id, userId));
  if (user) {
    const left = { username: user.username, leftAt: now.toISOString() };
    await tx
      .insert(workspaceFormerMembers)
      .values({ workspaceId, userId, ...left })
      .onConflictDoUpdate({
        target: [workspaceFormerMembers.workspaceId, workspaceFormerMembers.userId],
        set: left,
      });
  }
  await tx
    .delete(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
}

/** Takes a person below the actor out of the workspace. Their account stays. */
export async function removeWorkspaceMember(
  db: Db,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  opts: WorkspaceActor,
): Promise<{ role: UserRole }> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole, target } = await lockAccess(
      tx,
      { workspaceId, actorId: opts.actorId, targetId: userId },
      { ends: "target" },
    );
    assertCanManageMember(actorRole, "member");
    if (!target) throw personNotFound();
    assertCanManageMember(actorRole, target.role);
    await endMembership(tx, { workspaceId, userId }, opts.now ?? new Date());
    return { role: target.role };
  });
}

/** Leaves a workspace. Its owner has to hand it to somebody else first. */
export async function leaveWorkspace(
  db: Db,
  workspaceId: string,
  opts: WorkspaceActor,
): Promise<{ role: UserRole }> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole, actor } = await lockAccess(
      tx,
      { workspaceId, actorId: opts.actorId },
      { archived: true, ends: "actor" },
    );
    if (actorRole === "owner") {
      throw new ServiceError("forbidden", "Make somebody else the owner before you leave");
    }
    await endMembership(tx, { workspaceId, userId: actor.id }, opts.now ?? new Date());
    return { role: actorRole };
  });
}
