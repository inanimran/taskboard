import type { Db } from "@taskboard/database";
import { type UserRole, users, workspaceInvites, workspaceMembers } from "@taskboard/database/schema";
import { and, count, desc, eq, gt, inArray, isNull, type SQL } from "drizzle-orm";
import { ServiceError } from "./errors";
import { linkIsOpen, newLink } from "./linkTokens";
import { canManageMember, manageableRoles } from "./roles";
import { platformTransaction } from "./transaction";
import { assertCanManageMember, validateRole } from "./users";
import { lockAccess } from "./workspaceAccess";

/** A link into a workspace, without its token hash. */
export type InviteRecord = Omit<typeof workspaceInvites.$inferSelect, "tokenHash">;
export type InviteActor = { actorId: string };

const inviteColumns = {
  workspaceId: workspaceInvites.workspaceId,
  id: workspaceInvites.id,
  role: workspaceInvites.role,
  createdByUserId: workspaceInvites.createdByUserId,
  createdAt: workspaceInvites.createdAt,
  expiresAt: workspaceInvites.expiresAt,
  usedAt: workspaceInvites.usedAt,
  usedByUserId: workspaceInvites.usedByUserId,
  revokedAt: workspaceInvites.revokedAt,
};

/** Links one person may have open in one workspace. */
export const MAX_OPEN_INVITES = 20;
/**
 * Links one person may make in 24 hours, in all workspaces together. Each link allows some tries at
 * usernames that are taken, and makes at most one account, which has its own tries from then on.
 */
export const MAX_INVITES_A_DAY = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Makes a link into a workspace, as its owner (for an admin or member) or an admin (for a member). */
export async function createInvite(
  db: Db,
  input: { workspaceId: string; role: string },
  now: Date,
  opts: InviteActor,
): Promise<{ token: string; record: InviteRecord }> {
  const role = validateRole(input.role);
  const { token, row } = newLink(now);
  const record = await platformTransaction(db, async (tx) => {
    const { actorRole, workspace } = await lockAccess(tx, { ...input, actorId: opts.actorId });
    assertCanManageMember(actorRole, role);
    // The account is locked, so two links made at once cannot both be the last one allowed.
    const made = async (where: SQL | undefined): Promise<number> => {
      const mine = eq(workspaceInvites.createdByUserId, opts.actorId);
      const [row] = await tx.select({ n: count() }).from(workspaceInvites).where(and(mine, where));
      return row?.n ?? 0;
    };
    const yesterday = new Date(now.getTime() - DAY_MS).toISOString();
    if ((await made(gt(workspaceInvites.createdAt, yesterday))) >= MAX_INVITES_A_DAY) {
      throw new ServiceError(
        "conflict",
        `You have made ${MAX_INVITES_A_DAY} links in the last 24 hours. Try again later`,
      );
    }
    const open = await made(
      and(
        eq(workspaceInvites.workspaceId, workspace.id),
        linkIsOpen(workspaceInvites),
        gt(workspaceInvites.expiresAt, now.toISOString()),
      ),
    );
    if (open >= MAX_OPEN_INVITES) {
      throw new ServiceError(
        "conflict",
        `You already have ${MAX_OPEN_INVITES} open links here. Revoke one you no longer need`,
      );
    }
    const [inserted] = await tx
      .insert(workspaceInvites)
      .values({ ...row, workspaceId: workspace.id, role, createdByUserId: opts.actorId })
      .returning(inviteColumns);
    return inserted as InviteRecord;
  });
  return { token, record };
}

/** The open links into a workspace that this person could have made and that still work, newest first. */
export async function listOpenInvites(
  db: Db,
  { workspaceId }: { workspaceId: string },
  now: Date,
  opts: InviteActor,
): Promise<InviteRecord[]> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole } = await lockAccess(tx, { workspaceId, actorId: opts.actorId });
    assertCanManageMember(actorRole, "member");
    const rows = await tx
      .select({ invite: inviteColumns, creatorRole: workspaceMembers.role })
      .from(workspaceInvites)
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, workspaceInvites.workspaceId),
          eq(workspaceMembers.userId, workspaceInvites.createdByUserId),
        ),
      )
      .innerJoin(users, and(eq(users.id, workspaceMembers.userId), isNull(users.disabledAt)))
      .where(
        and(
          eq(workspaceInvites.workspaceId, workspaceId),
          inArray(workspaceInvites.role, manageableRoles(actorRole)),
          linkIsOpen(workspaceInvites),
          gt(workspaceInvites.expiresAt, now.toISOString()),
        ),
      )
      .orderBy(desc(workspaceInvites.createdAt), desc(workspaceInvites.id));
    return rows.filter((row) => canManageMember(row.creatorRole, row.invite.role)).map((row) => row.invite);
  });
}

/** Stops an open link, as somebody who could have made it; null when there is none to stop. */
export async function revokeInvite(
  db: Db,
  { workspaceId, id }: { workspaceId: string; id: string },
  now: Date,
  opts: InviteActor,
): Promise<InviteRecord | null> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole } = await lockAccess(tx, { workspaceId, actorId: opts.actorId });
    assertCanManageMember(actorRole, "member");
    const which = and(eq(workspaceInvites.workspaceId, workspaceId), eq(workspaceInvites.id, id));
    const [invite] = await tx.select(inviteColumns).from(workspaceInvites).where(which).for("update");
    if (!invite) return null;
    assertCanManageMember(actorRole, invite.role);
    if (invite.usedAt !== null || invite.revokedAt !== null) return null;
    const revokedAt = now.toISOString();
    await tx.update(workspaceInvites).set({ revokedAt }).where(which);
    return { ...invite, revokedAt };
  });
}

async function revokeOpenInvites(tx: Db, where: SQL | undefined, now: Date): Promise<void> {
  await tx
    .update(workspaceInvites)
    .set({ revokedAt: now.toISOString() })
    .where(and(where, linkIsOpen(workspaceInvites)));
}

/** Stops the links somebody made that their new role in the workspace no longer allows; null is no role. */
export async function revokeInvitesBeyond(
  tx: Db,
  { workspaceId, userId, role }: { workspaceId: string; userId: string; role: UserRole | null },
  now: Date,
): Promise<void> {
  const allowed = manageableRoles(role);
  const lost = (["admin", "member"] as const).filter((item) => !allowed.includes(item));
  if (!lost.length) return;
  await revokeOpenInvites(
    tx,
    and(
      eq(workspaceInvites.workspaceId, workspaceId),
      eq(workspaceInvites.createdByUserId, userId),
      inArray(workspaceInvites.role, lost),
    ),
    now,
  );
}

/** Stops every link an account made, in all workspaces, because the account is turned off. */
export async function revokeInvitesOf(tx: Db, userId: string, now: Date): Promise<void> {
  await revokeOpenInvites(tx, eq(workspaceInvites.createdByUserId, userId), now);
}
