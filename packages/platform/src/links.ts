import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import {
  passwordResetLinks,
  sessions,
  type UserRole,
  users,
  workspaceInvites,
  workspaces,
} from "@taskboard/database/schema";
import { and, eq, gt, lt, or } from "drizzle-orm";
import { initializePlatformAccount } from "./accountInit";
import { ServiceError } from "./errors";
import { InvalidLinkError, linkIsOpen, linkWithToken } from "./linkTokens";
import { revokeResetLinksOf } from "./resetLinks";
import { canManageAccount, canManageMember } from "./roles";
import { createSession } from "./sessions";
import { normalizeTimezone } from "./timezone";
import { platformTransaction } from "./transaction";
import {
  getUser,
  hashPassword,
  isNameTaken,
  lockUsers,
  NameNotFreeError,
  type ScryptOptions,
  type User,
  userFromRow,
  validateEmail,
  validateUsername,
} from "./users";
import { lockWorkspace, rolesIn } from "./workspaceAccess";
import { addWorkspaceMember } from "./workspaces";

/** Using a link of either kind: into a workspace, or to set a new password. */

const DAY_MS = 24 * 60 * 60 * 1000;
const PURGE_LINK_DAYS = 30;

/** A link checked as usable now, for passing from inspection into use without a second lookup. */
export type ResolvedLink =
  | {
      kind: "invite";
      linkId: string;
      creatorId: string;
      workspaceId: string;
      workspaceName: string;
      /** Nobody can join an archived workspace; the link waits until it is brought back. */
      archived: boolean;
      role: UserRole;
    }
  | { kind: "reset"; linkId: string; creatorId: string; user: User };

export type InspectedLink =
  | {
      kind: "invite";
      /** So somebody who is signed in can be told that they are already in it. */
      workspaceId: string;
      workspaceName: string;
      archived: boolean;
      role: UserRole;
    }
  | { kind: "reset"; username: string };

export type AcceptLinkInput = {
  username?: string;
  email?: string;
  password: string;
  timezone?: string;
};
export type AcceptedLink = {
  kind: "invite" | "reset";
  user: User;
  sessionToken: string;
  /** Where an invite led to; null for a reset. */
  workspaceId: string | null;
};

/**
 * A link that would work right now: open, its maker still allowed to make it, and its aim valid. One
 * into an archived workspace is found too, and marked, so its holder can be told why it does not work.
 */
async function findUsableLink(db: Db, rawToken: string, now: Date): Promise<ResolvedLink | null> {
  const [invite] = await db
    .select({ link: workspaceInvites, workspace: workspaces })
    .from(workspaceInvites)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
    .where(linkWithToken(workspaceInvites, rawToken, now))
    .limit(1);
  if (invite) {
    const { id: linkId, workspaceId, role, createdByUserId: creatorId } = invite.link;
    const creator = await getUser(db, creatorId);
    if (!creator || creator.disabledAt !== null) return null;
    const creatorRole = (await rolesIn(db, workspaceId, [creatorId])).get(creatorId) ?? null;
    if (!canManageMember(creatorRole, role)) return null;
    const { name: workspaceName, archivedAt } = invite.workspace;
    const archived = archivedAt !== null;
    return { kind: "invite", linkId, creatorId, workspaceId, workspaceName, archived, role };
  }
  const [reset] = await db
    .select()
    .from(passwordResetLinks)
    .where(linkWithToken(passwordResetLinks, rawToken, now))
    .limit(1);
  if (!reset) return null;
  const creator = await getUser(db, reset.createdByUserId);
  const user = await getUser(db, reset.userId);
  if (!creator || creator.disabledAt !== null || !user || user.disabledAt !== null) return null;
  if (!canManageAccount(creator.role, user.role)) return null;
  return { kind: "reset", linkId: reset.id, creatorId: creator.id, user };
}

/** Resolves a raw token to a link that would work right now, or throws the shared invalid error. */
export async function resolveLink(db: Db, rawToken: string, now: Date): Promise<ResolvedLink> {
  const resolved = await findUsableLink(db, rawToken, now);
  if (!resolved) throw new InvalidLinkError();
  return resolved;
}

/** Tells what a link does, or throws the shared invalid-link error. */
export async function inspectLink(db: Db, rawToken: string, now: Date): Promise<InspectedLink> {
  const link = await resolveLink(db, rawToken, now);
  return link.kind === "invite"
    ? {
        kind: "invite",
        workspaceId: link.workspaceId,
        workspaceName: link.workspaceName,
        archived: link.archived,
        role: link.role,
      }
    : { kind: "reset", username: link.user.username };
}

type ResolvedInvite = Extract<ResolvedLink, { kind: "invite" }>;

/**
 * Locks an invite with everything it depends on and checks all of it again: its maker, the workspace
 * and the link itself. `joinerId` is the account that uses it, when there is one already.
 */
async function lockInvite(tx: Db, invite: ResolvedInvite, now: Date, joinerId?: string) {
  const { creatorId, workspaceId, linkId } = invite;
  const locked = await lockUsers(tx, joinerId === undefined ? [creatorId] : [creatorId, joinerId]);
  const workspace = await lockWorkspace(tx, workspaceId, "share");
  const creator = locked.get(creatorId);
  const creatorRole = (await rolesIn(tx, workspaceId, [creatorId])).get(creatorId) ?? null;
  const [link] = await tx
    .select()
    .from(workspaceInvites)
    .where(
      and(
        eq(workspaceInvites.workspaceId, workspaceId),
        eq(workspaceInvites.id, linkId),
        linkIsOpen(workspaceInvites),
        gt(workspaceInvites.expiresAt, now.toISOString()),
      ),
    )
    .limit(1)
    .for("update");
  if (!link || !workspace || workspace.archivedAt !== null) throw new InvalidLinkError();
  if (!creator || creator.disabledAt !== null) throw new InvalidLinkError();
  if (!canManageMember(creatorRole, link.role)) throw new InvalidLinkError();
  return {
    joiner: joinerId === undefined ? undefined : locked.get(joinerId),
    /** Puts the account in the workspace and uses up the link. */
    join: async (userId: string, timezone: string | null) => {
      await addWorkspaceMember(tx, { workspaceId, userId, role: link.role }, now);
      await initializePlatformAccount(tx, { userId, workspaceId }, now, { timezone });
      await tx
        .update(workspaceInvites)
        .set({ usedAt: now.toISOString(), usedByUserId: userId })
        .where(and(eq(workspaceInvites.workspaceId, workspaceId), eq(workspaceInvites.id, linkId)));
    },
  };
}

async function joinAsNewPerson(
  db: Db,
  invite: ResolvedInvite,
  input: AcceptLinkInput,
  now: Date,
  opts: ScryptOptions,
): Promise<AcceptedLink> {
  const username = validateUsername(input.username ?? "");
  const email = validateEmail(input.email ?? "");
  const timezone = input.timezone === undefined ? null : normalizeTimezone(input.timezone);
  if (input.timezone !== undefined && !timezone) throw new ServiceError("invalid", "Unknown timezone");
  const passwordHash = await hashPassword(input.password, opts.cost);
  return await platformTransaction(db, async (tx) => {
    const { join } = await lockInvite(tx, invite, now);
    // A link gives a role in its workspace only; on the server everybody starts as a member.
    const [row] = await tx
      .insert(users)
      .values({ id: randomUUID(), username, email, passwordHash, role: "member" })
      .returning();
    if (!row) throw new ServiceError("not_found", "user not found");
    await join(row.id, timezone);
    const sessionToken = await createSession(tx, row.id, { now });
    return { kind: "invite", user: userFromRow(row), sessionToken, workspaceId: invite.workspaceId };
  });
}

async function resetPassword(
  db: Db,
  reset: Extract<ResolvedLink, { kind: "reset" }>,
  input: AcceptLinkInput,
  now: Date,
  opts: ScryptOptions,
): Promise<AcceptedLink> {
  const passwordHash = await hashPassword(input.password, opts.cost);
  const nowIso = now.toISOString();
  return await platformTransaction(db, async (tx) => {
    const locked = await lockUsers(tx, [reset.user.id, reset.creatorId]);
    const user = locked.get(reset.user.id);
    const creator = locked.get(reset.creatorId);
    if (!user || user.disabledAt !== null) throw new InvalidLinkError();
    if (!creator || creator.disabledAt !== null) throw new InvalidLinkError();
    if (!canManageAccount(creator.role, user.role)) throw new InvalidLinkError();
    const used = await tx
      .update(passwordResetLinks)
      .set({ usedAt: nowIso })
      .where(
        and(
          eq(passwordResetLinks.id, reset.linkId),
          linkIsOpen(passwordResetLinks),
          gt(passwordResetLinks.expiresAt, nowIso),
        ),
      );
    if (!used.rowCount) throw new InvalidLinkError();
    await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await revokeResetLinksOf(tx, user.id, nowIso);
    const sessionToken = await createSession(tx, user.id, { now });
    return { kind: "reset", user, sessionToken, workspaceId: null };
  });
}

/**
 * Uses a link without being signed in: an invite creates the account and puts it in the workspace, a
 * reset sets the password and ends the sessions. The link is resolved before looking at the form or
 * hashing (unless the caller already did), and checked again under lock. Everything commits together;
 * a failure such as a taken username leaves the link usable.
 */
export async function acceptLink(
  db: Db,
  tokenOrResolved: string | ResolvedLink,
  input: AcceptLinkInput,
  now: Date,
  opts: ScryptOptions = {},
): Promise<AcceptedLink> {
  const link =
    typeof tokenOrResolved === "string" ? await resolveLink(db, tokenOrResolved, now) : tokenOrResolved;
  try {
    return link.kind === "invite"
      ? await joinAsNewPerson(db, link, input, now, opts)
      : await resetPassword(db, link, input, now, opts);
  } catch (err) {
    if (isNameTaken(err)) throw new NameNotFreeError(" If you already have an account, sign in instead.");
    throw err;
  }
}

/**
 * Uses an invite as somebody who has an account and is signed in, which only adds the membership.
 * Somebody who is already in the workspace is told so, and the link stays usable for its real aim.
 */
export async function joinWithInvite(
  db: Db,
  tokenOrResolved: string | ResolvedLink,
  userId: string,
  now: Date,
): Promise<{ workspaceId: string; role: UserRole }> {
  const link =
    typeof tokenOrResolved === "string" ? await resolveLink(db, tokenOrResolved, now) : tokenOrResolved;
  if (link.kind !== "invite") throw new InvalidLinkError();
  return await platformTransaction(db, async (tx) => {
    const { joiner, join } = await lockInvite(tx, link, now, userId);
    if (!joiner || joiner.disabledAt !== null) {
      throw new ServiceError("forbidden", "Only an enabled account can join a workspace");
    }
    if ((await rolesIn(tx, link.workspaceId, [userId])).has(userId)) {
      throw new ServiceError("conflict", "You are already in this workspace");
    }
    await join(userId, null);
    return { workspaceId: link.workspaceId, role: link.role };
  });
}

/** Removes links that expired, were used or were revoked more than 30 days ago. */
export async function purgeOldLinks(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - PURGE_LINK_DAYS * DAY_MS).toISOString();
  let purged = 0;
  for (const table of [passwordResetLinks, workspaceInvites]) {
    const old = or(lt(table.expiresAt, cutoff), lt(table.usedAt, cutoff), lt(table.revokedAt, cutoff));
    purged += (await db.delete(table).where(old)).rowCount ?? 0;
  }
  return purged;
}
