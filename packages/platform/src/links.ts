import { randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import { sessions, userLinks, users } from "@taskboard/database/schema";
import { and, desc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { initializePlatformAccount } from "./accountInit";
import { ServiceError } from "./errors";
import { hashToken } from "./hash";
import { canManageAccount, type UserRole } from "./roles";
import { createSession } from "./sessions";
import { normalizeTimezone } from "./timezone";
import { platformTransaction } from "./transaction";
import {
  actorOf,
  assertCanManage,
  hashPassword,
  lockUsers,
  mapUserUniqueError,
  type ScryptOptions,
  type User,
  userFromRow,
  validateEmail,
  validateRole,
  validateUsername,
} from "./users";
import { addWorkspaceMember, firstWorkspaceOf } from "./workspaces";

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_LINK_TTL_DAYS = 7;
const PURGE_USER_LINK_DAYS = 30;

type UserLinkRow = typeof userLinks.$inferSelect;
export type UserLinkRecord = Omit<UserLinkRow, "tokenHash">;
export type UserLinkInput = { kind: "invite"; role: string } | { kind: "reset"; userId: string };
export type AdminLinkOptions = { actorId: string };
export type InspectedLink = { kind: "invite" } | { kind: "reset"; username: string };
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
};

/** Any dead or no-longer-allowed link, so callers can tell a bad token from a form mistake. */
export class InvalidLinkError extends ServiceError {
  constructor() {
    super("invalid", "That link is invalid or has expired");
    this.name = "InvalidLinkError";
  }
}

function linkError(): ServiceError {
  return new InvalidLinkError();
}

function recordOf(row: UserLinkRow): UserLinkRecord {
  const { tokenHash: _tokenHash, ...record } = row;
  return record;
}

function validLinkWhere(rawToken: string, now: Date) {
  return and(
    eq(userLinks.tokenHash, hashToken(rawToken)),
    isNull(userLinks.usedAt),
    isNull(userLinks.revokedAt),
    gt(userLinks.expiresAt, now.toISOString()),
  );
}

function managerError(): ServiceError {
  return new ServiceError("forbidden", "Only an admin can do that");
}

type ResolvedLink = {
  link: UserLinkRow;
  creator: User;
  target?: User;
};

/** A link already checked as usable now, for passing from inspection into accept without a reread. */
export type ResolvedUserLink = {
  linkId: string;
  kind: "invite" | "reset";
  creator: User;
  target?: User;
};

async function findUser(db: Db, id: string): Promise<User | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ? userFromRow(row) : undefined;
}

/** A link that would work right now: open, its creator allowed and its target, if any, valid. */
async function resolveValidLink(db: Db, rawToken: string, now: Date): Promise<ResolvedLink | null> {
  const [link] = await db.select().from(userLinks).where(validLinkWhere(rawToken, now)).limit(1);
  if (!link) return null;
  const creator = await findUser(db, link.createdByUserId);
  if (!creator || creator.disabledAt !== null) return null;
  if (link.kind === "invite") {
    if (!canManageAccount(creator.role, link.role)) return null;
    return { link, creator };
  }
  const target = link.userId ? await findUser(db, link.userId) : undefined;
  if (!target || target.disabledAt !== null) return null;
  if (!canManageAccount(creator.role, target.role)) return null;
  return { link, creator, target };
}

/** Resolves a raw token to a link that would work right now, or throws the shared invalid error. */
export async function resolveUserLink(db: Db, rawToken: string, now: Date): Promise<ResolvedUserLink> {
  const resolved = await resolveValidLink(db, rawToken, now);
  if (!resolved) throw linkError();
  return {
    linkId: resolved.link.id,
    kind: resolved.link.kind,
    creator: resolved.creator,
    ...(resolved.target ? { target: resolved.target } : {}),
  };
}

/** Mints an invite or reset link. The raw token is returned once; only its SHA-256 hash is stored. */
export async function createUserLink(
  db: Db,
  input: UserLinkInput,
  now: Date,
  opts: AdminLinkOptions,
): Promise<{ token: string; record: UserLinkRecord }> {
  let role: UserRole | null = null;
  if (input.kind === "invite") {
    role = validateRole(input.role);
  } else if (input.kind !== "reset") {
    throw new ServiceError("invalid", "Link kind must be invite or reset");
  }

  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + USER_LINK_TTL_DAYS * DAY_MS).toISOString();

  try {
    const row = await platformTransaction(db, async (tx) => {
      const txDb = tx as unknown as Db;
      const lockedIds = [opts.actorId];
      if (input.kind === "reset") lockedIds.push(input.userId);
      const locked = await lockUsers(txDb, lockedIds);
      const actor = actorOf(locked, opts.actorId);
      let userId: string | null = null;
      if (input.kind === "invite") {
        assertCanManage(actor, role);
      } else {
        const target = locked.get(input.userId);
        if (!target) throw new ServiceError("not_found", "user not found");
        assertCanManage(actor, target.role);
        if (target.disabledAt !== null) throw new ServiceError("conflict", "That account is disabled");
        userId = target.id;
      }
      const [inserted] = await tx
        .insert(userLinks)
        .values({
          id,
          kind: input.kind,
          tokenHash: hashToken(token),
          role,
          userId,
          createdByUserId: opts.actorId,
          createdAt,
          expiresAt,
        })
        .returning();
      if (!inserted) throw new ServiceError("not_found", "Link not found");
      return inserted;
    });
    return { token, record: recordOf(row) };
  } catch (err) {
    mapUserUniqueError(err);
  }
}

/** Open links this actor could have made and that would still work now, newest first. */
export async function listOpenUserLinks(db: Db, actorId: string, now: Date): Promise<UserLinkRecord[]> {
  const actorRow = await findUser(db, actorId);
  if (!actorRow || actorRow.disabledAt !== null) throw managerError();
  const actor = actorRow;
  if (!canManageAccount(actor.role, "member")) throw managerError();
  const rows = await db
    .select({
      id: userLinks.id,
      kind: userLinks.kind,
      role: userLinks.role,
      userId: userLinks.userId,
      createdByUserId: userLinks.createdByUserId,
      createdAt: userLinks.createdAt,
      expiresAt: userLinks.expiresAt,
      usedAt: userLinks.usedAt,
      revokedAt: userLinks.revokedAt,
    })
    .from(userLinks)
    .where(
      and(isNull(userLinks.usedAt), isNull(userLinks.revokedAt), gt(userLinks.expiresAt, now.toISOString())),
    )
    .orderBy(desc(userLinks.createdAt), desc(userLinks.id));
  const userIds = [
    ...new Set(
      rows.flatMap((row) => [
        row.createdByUserId,
        ...(row.kind === "reset" && row.userId ? [row.userId] : []),
      ]),
    ),
  ];
  const people = new Map<string, User>();
  if (userIds.length) {
    const found = await db.select().from(users).where(inArray(users.id, userIds));
    for (const row of found) people.set(row.id, userFromRow(row));
  }
  return rows.filter((row) => {
    const creator = people.get(row.createdByUserId);
    if (!creator || creator.disabledAt !== null) return false;
    if (row.kind === "invite") {
      return canManageAccount(creator.role, row.role) && canManageAccount(actor.role, row.role);
    }
    const target = row.userId ? people.get(row.userId) : undefined;
    if (!target || target.disabledAt !== null) return false;
    return canManageAccount(creator.role, target.role) && canManageAccount(actor.role, target.role);
  });
}

/** Revokes an open link as an enabled manager who could have made it; returns the link when revoked. */
export async function revokeUserLink(
  db: Db,
  id: string,
  now: Date,
  opts: AdminLinkOptions,
): Promise<UserLinkRecord | null> {
  return await platformTransaction(db, async (tx) => {
    const txDb = tx as unknown as Db;
    const [peek] = await tx.select().from(userLinks).where(eq(userLinks.id, id)).limit(1);
    const lockedIds = [opts.actorId];
    if (peek?.kind === "reset" && peek.userId) lockedIds.push(peek.userId);
    const locked = await lockUsers(txDb, lockedIds);
    const actor = actorOf(locked, opts.actorId);
    if (!canManageAccount(actor.role, "member")) throw managerError();
    if (!peek) return null;
    const [link] = await tx.select().from(userLinks).where(eq(userLinks.id, id)).limit(1).for("update");
    if (!link) return null;
    if (link.kind === "invite") {
      assertCanManage(actor, link.role);
    } else {
      assertCanManage(actor, locked.get(link.userId ?? "")?.role ?? null);
    }
    const [updated] = await tx
      .update(userLinks)
      .set({ revokedAt: now.toISOString() })
      .where(and(eq(userLinks.id, id), isNull(userLinks.usedAt), isNull(userLinks.revokedAt)))
      .returning();
    return updated ? recordOf(updated) : null;
  });
}

/** Removes links that expired, were used or were revoked more than 30 days ago. */
export async function purgeOldUserLinks(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - PURGE_USER_LINK_DAYS * DAY_MS).toISOString();
  const result = await db
    .delete(userLinks)
    .where(
      or(lt(userLinks.expiresAt, cutoff), lt(userLinks.usedAt, cutoff), lt(userLinks.revokedAt, cutoff)),
    );
  return result.rowCount ?? 0;
}

/** Tells what a link does, or throws the shared invalid-link error. */
export async function inspectUserLink(db: Db, rawToken: string, now: Date): Promise<InspectedLink> {
  const resolved = await resolveUserLink(db, rawToken, now);
  if (resolved.kind === "invite") return { kind: "invite" };
  return { kind: "reset", username: (resolved.target as User).username };
}

/**
 * Accepts an invite (creating the account with the link's role) or a reset (setting the password and
 * ending sessions). Resolves the link once before looking at the form or hashing (unless the caller
 * already resolved it), and rechecks all of it under lock in the transaction. Marking the link used,
 * changing the account and creating its session commit together; a failure such as a taken username
 * rolls all of it back and leaves the link usable.
 */
export async function acceptUserLink(
  db: Db,
  tokenOrResolved: string | ResolvedUserLink,
  input: AcceptLinkInput,
  now: Date,
  opts: ScryptOptions = {},
): Promise<AcceptedLink> {
  const resolved =
    typeof tokenOrResolved === "string" ? await resolveUserLink(db, tokenOrResolved, now) : tokenOrResolved;
  const kind = resolved.kind;
  const linkId = resolved.linkId;
  let username: string | undefined;
  let email: string | undefined;
  let timezone: string | null = null;
  if (kind === "invite") {
    username = validateUsername(input.username ?? "");
    email = validateEmail(input.email ?? "");
    if (input.timezone !== undefined) {
      timezone = normalizeTimezone(input.timezone);
      if (!timezone) throw new ServiceError("invalid", "Unknown timezone");
    }
  }
  const passwordHash = await hashPassword(input.password, opts.cost);
  const nowIso = now.toISOString();

  try {
    return await platformTransaction(db, async (tx) => {
      const txDb = tx as unknown as Db;
      if (kind === "invite") {
        const locked = await lockUsers(txDb, [resolved.creator.id]);
        const creator = locked.get(resolved.creator.id);
        if (!creator || creator.disabledAt !== null) throw linkError();
        const [link] = await tx
          .select()
          .from(userLinks)
          .where(
            and(
              eq(userLinks.id, linkId),
              isNull(userLinks.usedAt),
              isNull(userLinks.revokedAt),
              gt(userLinks.expiresAt, now.toISOString()),
            ),
          )
          .limit(1)
          .for("update");
        if (!link) throw linkError();
        if (link.id !== linkId || link.kind !== "invite" || link.createdByUserId !== creator.id) {
          throw linkError();
        }
        if (!canManageAccount(creator.role, link.role)) throw linkError();
        const [row] = await tx
          .insert(users)
          .values({
            id: randomUUID(),
            username: username as string,
            email: email as string,
            passwordHash,
            role: link.role ?? "member",
          })
          .returning();
        if (!row) throw new ServiceError("not_found", "user not found");
        const workspaceId = await firstWorkspaceOf(txDb, creator.id);
        await addWorkspaceMember(txDb, { workspaceId, userId: row.id, role: row.role }, now);
        await initializePlatformAccount(txDb, { userId: row.id, workspaceId }, now, { timezone });
        await tx.update(userLinks).set({ usedAt: nowIso }).where(eq(userLinks.id, link.id));
        const sessionToken = await createSession(txDb, row.id, { now });
        return { kind: "invite" as const, user: userFromRow(row), sessionToken };
      }

      if (!resolved.target) throw linkError();
      const locked = await lockUsers(txDb, [resolved.target.id, resolved.creator.id]);
      const user = locked.get(resolved.target.id);
      const creator = locked.get(resolved.creator.id);
      if (!user || user.disabledAt !== null) throw linkError();
      if (!creator || creator.disabledAt !== null) throw linkError();
      const [link] = await tx
        .select()
        .from(userLinks)
        .where(
          and(
            eq(userLinks.id, linkId),
            isNull(userLinks.usedAt),
            isNull(userLinks.revokedAt),
            gt(userLinks.expiresAt, now.toISOString()),
          ),
        )
        .limit(1)
        .for("update");
      if (!link) throw linkError();
      if (link.id !== linkId || link.kind !== "reset" || link.userId !== user.id) throw linkError();
      if (!canManageAccount(creator.role, user.role)) throw linkError();
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await tx.update(userLinks).set({ usedAt: nowIso }).where(eq(userLinks.id, link.id));
      await tx
        .update(userLinks)
        .set({ revokedAt: nowIso })
        .where(
          and(
            eq(userLinks.kind, "reset"),
            eq(userLinks.userId, user.id),
            isNull(userLinks.usedAt),
            isNull(userLinks.revokedAt),
          ),
        );
      const sessionToken = await createSession(txDb, user.id, { now });
      return { kind: "reset" as const, user, sessionToken };
    });
  } catch (err) {
    mapUserUniqueError(err);
  }
}
