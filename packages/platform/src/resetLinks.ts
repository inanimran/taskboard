import type { Db } from "@taskboard/database";
import { passwordResetLinks, users } from "@taskboard/database/schema";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { ServiceError } from "./errors";
import { linkIsOpen, newLink } from "./linkTokens";
import { canManageAccount, manageableRoles } from "./roles";
import { platformTransaction } from "./transaction";
import { actorOf, assertCanManage, lockUsers } from "./users";

/**
 * Links to set a new password. They belong to the server, not to a workspace: an account can be in
 * several, so only who manages accounts on the server may make one.
 */

export type ResetLinkRecord = Omit<typeof passwordResetLinks.$inferSelect, "tokenHash">;
export type AdminLinkOptions = { actorId: string };

const linkColumns = {
  id: passwordResetLinks.id,
  userId: passwordResetLinks.userId,
  createdByUserId: passwordResetLinks.createdByUserId,
  createdAt: passwordResetLinks.createdAt,
  expiresAt: passwordResetLinks.expiresAt,
  usedAt: passwordResetLinks.usedAt,
  revokedAt: passwordResetLinks.revokedAt,
};

/** Makes a reset link for an account below the actor. The token is returned once. */
export async function createResetLink(
  db: Db,
  userId: string,
  now: Date,
  opts: AdminLinkOptions,
): Promise<{ token: string; record: ResetLinkRecord }> {
  const { token, row } = newLink(now);
  const record = await platformTransaction(db, async (tx) => {
    const locked = await lockUsers(tx, [opts.actorId, userId]);
    const actor = actorOf(locked, opts.actorId);
    assertCanManage(actor, "member");
    const target = locked.get(userId);
    if (!target) throw new ServiceError("not_found", "user not found");
    assertCanManage(actor, target.role);
    if (target.disabledAt !== null) throw new ServiceError("conflict", "That account is disabled");
    const [inserted] = await tx
      .insert(passwordResetLinks)
      .values({ ...row, userId: target.id, createdByUserId: actor.id })
      .returning(linkColumns);
    return inserted as ResetLinkRecord;
  });
  return { token, record };
}

/** The open reset links this person could have made and that would still work now, newest first. */
export async function listOpenResetLinks(db: Db, actorId: string, now: Date): Promise<ResetLinkRecord[]> {
  return await platformTransaction(db, async (tx) => {
    const actor = actorOf(await lockUsers(tx, [actorId]), actorId);
    assertCanManage(actor, "member");
    const target = alias(users, "target");
    const creator = alias(users, "creator");
    const rows = await tx
      .select({ link: linkColumns, targetRole: target.role, creatorRole: creator.role })
      .from(passwordResetLinks)
      .innerJoin(target, eq(target.id, passwordResetLinks.userId))
      .innerJoin(creator, eq(creator.id, passwordResetLinks.createdByUserId))
      .where(
        and(
          linkIsOpen(passwordResetLinks),
          gt(passwordResetLinks.expiresAt, now.toISOString()),
          isNull(target.disabledAt),
          isNull(creator.disabledAt),
          inArray(target.role, manageableRoles(actor.role)),
        ),
      )
      .orderBy(desc(passwordResetLinks.createdAt), desc(passwordResetLinks.id));
    return rows.filter((row) => canManageAccount(row.creatorRole, row.targetRole)).map((row) => row.link);
  });
}

/** Stops an open reset link, as somebody who could have made it; null when there is none to stop. */
export async function revokeResetLink(
  db: Db,
  id: string,
  now: Date,
  opts: AdminLinkOptions,
): Promise<ResetLinkRecord | null> {
  return await platformTransaction(db, async (tx) => {
    const which = eq(passwordResetLinks.id, id);
    const [peek] = await tx.select(linkColumns).from(passwordResetLinks).where(which).limit(1);
    const locked = await lockUsers(tx, peek ? [opts.actorId, peek.userId] : [opts.actorId]);
    const actor = actorOf(locked, opts.actorId);
    assertCanManage(actor, "member");
    if (!peek) return null;
    assertCanManage(actor, locked.get(peek.userId)?.role ?? null);
    const [revoked] = await tx
      .update(passwordResetLinks)
      .set({ revokedAt: now.toISOString() })
      .where(and(which, linkIsOpen(passwordResetLinks)))
      .returning(linkColumns);
    return revoked ?? null;
  });
}

/** Stops open reset links: those for an account, and with `made` also those it made for others. */
export async function revokeResetLinksOf(
  tx: Db,
  userId: string,
  nowIso: string,
  opts: { made?: boolean } = {},
): Promise<void> {
  const forThem = eq(passwordResetLinks.userId, userId);
  await tx
    .update(passwordResetLinks)
    .set({ revokedAt: nowIso })
    .where(
      and(
        opts.made ? or(forThem, eq(passwordResetLinks.createdByUserId, userId)) : forThem,
        linkIsOpen(passwordResetLinks),
      ),
    );
}
