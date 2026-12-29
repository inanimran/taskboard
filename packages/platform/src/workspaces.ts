import { randomUUID } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { type UserRole, users, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, asc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { initializePlatformAccount } from "./accountInit";
import { ServiceError } from "./errors";
import { revokeInvitesBeyond } from "./invites";
import { canManageAccount, canManageMember } from "./roles";
import { slugFor, validateSlug } from "./slugs";
import { platformTransaction } from "./transaction";
import { type AdminWriteOptions, actorOf, lockUsers, type User } from "./users";
import {
  assertServerManager,
  lockAccess,
  lockWorkspace,
  ownerIdOf,
  personNotFound,
  rolesIn,
  type WorkspaceRow,
  workspaceArchived,
  workspaceNotFound,
} from "./workspaceAccess";

const DEFAULT_NAME = "Workspace";
const MAX_NAME_LENGTH = 100;

export type WorkspaceRecord = {
  id: string;
  slug: string;
  name: string;
  archivedAt: string | null;
  createdAt: string;
};
export type WorkspaceActor = Pick<AdminWriteOptions, "actorId" | "now">;

function recordOf({ id, slug, name, archivedAt, createdAt }: WorkspaceRow): WorkspaceRecord {
  return { id, slug, name, archivedAt, createdAt };
}

export function validateWorkspaceName(name: string): string {
  const value = name.trim();
  if (!value) throw new ServiceError("invalid", "Enter a name");
  if (value.length > MAX_NAME_LENGTH) {
    throw new ServiceError("invalid", `The name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return value;
}

function mapSlugTaken(err: unknown): never {
  if (dbErrorCode(err) === "23505" && dbErrorConstraint(err) === "workspaces_slug_unique") {
    throw new ServiceError("conflict", "That address is already taken");
  }
  throw err;
}

async function insertWorkspace(
  db: Db,
  input: { name: string; slug: string; ownerId: string },
  now: Date,
): Promise<WorkspaceRow> {
  const { name, slug, ownerId } = input;
  const nowIso = now.toISOString();
  const [row] = await db
    .insert(workspaces)
    .values({ id: randomUUID(), slug, name, createdAt: nowIso, updatedAt: nowIso })
    .returning();
  if (!row) throw workspaceNotFound();
  await addWorkspaceMember(db, { workspaceId: row.id, userId: ownerId, role: "owner" }, now);
  return row;
}

/** Creates the workspace that comes with the first account, which owns it. Returns its id. */
export async function createFirstWorkspace(
  db: Db,
  input: { ownerId: string; name?: string },
  now: Date,
): Promise<string> {
  const name = validateWorkspaceName(input.name ?? DEFAULT_NAME);
  // Nothing exists yet, so any name that is not reserved is free.
  const slug = input.name === undefined ? "main" : slugFor(name);
  return (await insertWorkspace(db, { name, slug, ownerId: input.ownerId }, now)).id;
}

/** Puts an account into a workspace. The caller has checked that it may, and holds the locks. */
export async function addWorkspaceMember(
  db: Db,
  member: { workspaceId: string; userId: string; role: UserRole },
  now: Date,
): Promise<void> {
  await db.insert(workspaceMembers).values({ ...member, joinedAt: now.toISOString() });
}

/**
 * Creates a workspace as the server's owner or an admin. Whoever creates it owns it, unless they
 * name another account as its owner; then they are not in it themselves.
 */
export async function createWorkspace(
  db: Db,
  input: { name: string; slug: string; ownerId?: string },
  opts: WorkspaceActor,
): Promise<WorkspaceRecord> {
  const now = opts.now ?? new Date();
  const ownerId = input.ownerId ?? opts.actorId;
  try {
    return await platformTransaction(db, async (tx) => {
      const locked = await lockUsers(tx, [opts.actorId, ownerId]);
      assertServerManager(actorOf(locked, opts.actorId));
      const name = validateWorkspaceName(input.name);
      const slug = validateSlug(input.slug);
      const owner = locked.get(ownerId);
      if (!owner) throw new ServiceError("not_found", "user not found");
      if (owner.disabledAt !== null) throw new ServiceError("conflict", "That account is disabled");
      const row = await insertWorkspace(tx, { name, slug, ownerId }, now);
      await initializePlatformAccount(tx, { userId: ownerId, workspaceId: row.id }, now, { timezone: null });
      return recordOf(row);
    });
  } catch (err) {
    mapSlugTaken(err);
  }
}

/**
 * Changes a workspace's address, which is up to the server's owner and admins: whether one is taken
 * says something about other workspaces. The old address stops working.
 */
export async function changeWorkspaceAddress(
  db: Db,
  workspaceId: string,
  slug: string,
  opts: WorkspaceActor,
): Promise<WorkspaceRecord> {
  try {
    return await platformTransaction(db, async (tx) => {
      assertServerManager(actorOf(await lockUsers(tx, [opts.actorId]), opts.actorId));
      const next = { slug: validateSlug(slug), updatedAt: (opts.now ?? new Date()).toISOString() };
      const [row] = await tx.update(workspaces).set(next).where(eq(workspaces.id, workspaceId)).returning();
      if (!row) throw workspaceNotFound();
      return recordOf(row);
    });
  } catch (err) {
    mapSlugTaken(err);
  }
}

export type WorkspaceOfPerson = WorkspaceRecord & {
  role: UserRole;
  /** Whom to ask, for example to bring an archived one back. */
  owner: { id: string; username: string };
};

/** The workspaces an account is in, archived ones too, in the order it joined them. */
export async function listWorkspacesOf(db: Db, userId: string): Promise<WorkspaceOfPerson[]> {
  const ownership = alias(workspaceMembers, "ownership");
  const rows = await db
    .select({
      workspace: workspaces,
      role: workspaceMembers.role,
      owner: { id: users.id, username: users.username },
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(ownership, and(eq(ownership.workspaceId, workspaces.id), eq(ownership.role, "owner")))
    .innerJoin(users, eq(users.id, ownership.userId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.id));
  return rows.map(({ workspace, role, owner }) => ({ ...recordOf(workspace), role, owner }));
}

/** One of the account's workspaces, by id; null for every other one. */
export async function getWorkspaceOf(
  db: Db,
  userId: string,
  workspaceId: string,
): Promise<WorkspaceOfPerson | null> {
  return (await listWorkspacesOf(db, userId)).find((workspace) => workspace.id === workspaceId) ?? null;
}

export type ServerWorkspace = WorkspaceRecord & {
  owner: { id: string; username: string; disabled: boolean };
};

/** Every workspace with its owner and nothing from inside, for the server's owner and admins. */
export async function listServerWorkspaces(db: Db, actorId: string): Promise<ServerWorkspace[]> {
  return await platformTransaction(db, async (tx) => {
    assertServerManager(actorOf(await lockUsers(tx, [actorId]), actorId));
    const rows = await tx
      .select({ workspace: workspaces, owner: users })
      .from(workspaces)
      .innerJoin(
        workspaceMembers,
        and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.role, "owner")),
      )
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .orderBy(asc(workspaces.createdAt), asc(workspaces.id));
    return rows.map(({ workspace, owner }) => ({
      ...recordOf(workspace),
      owner: { id: owner.id, username: owner.username, disabled: owner.disabledAt !== null },
    }));
  });
}

/** Changes the name, which like the other shared settings is up to the workspace's owner and admins. */
export async function renameWorkspace(
  db: Db,
  workspaceId: string,
  name: string,
  opts: WorkspaceActor,
): Promise<WorkspaceRecord> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole, workspace } = await lockAccess(
      tx,
      { workspaceId, actorId: opts.actorId },
      { mode: "change" },
    );
    if (!canManageMember(actorRole, "member")) {
      throw new ServiceError("forbidden", "Only owners and admins can change shared settings");
    }
    const next = { name: validateWorkspaceName(name), updatedAt: (opts.now ?? new Date()).toISOString() };
    await tx.update(workspaces).set(next).where(eq(workspaces.id, workspace.id));
    return recordOf({ ...workspace, ...next });
  });
}

/**
 * Archives a workspace or brings it back, as its owner. In an archived one nobody works and no key
 * works, and it stays as it is until it is brought back.
 */
export async function setWorkspaceArchived(
  db: Db,
  workspaceId: string,
  archived: boolean,
  opts: WorkspaceActor,
): Promise<WorkspaceRecord> {
  return await platformTransaction(db, async (tx) => {
    const { actorRole, workspace } = await lockAccess(
      tx,
      { workspaceId, actorId: opts.actorId },
      { mode: "change", archived: true },
    );
    if (actorRole !== "owner") {
      throw new ServiceError("forbidden", "Only the workspace's owner can do that");
    }
    if ((workspace.archivedAt !== null) === archived) return recordOf(workspace);
    const nowIso = (opts.now ?? new Date()).toISOString();
    const next = { archivedAt: archived ? nowIso : null, updatedAt: nowIso };
    await tx.update(workspaces).set(next).where(eq(workspaces.id, workspace.id));
    return recordOf({ ...workspace, ...next });
  });
}

/**
 * Whether somebody on the server may name a new owner: only while the present one is turned off.
 * Until then it is as if they had asked about a workspace that does not exist, like everywhere else.
 */
function assertMayReplaceOwner(actor: User, owner: User, isMember: boolean): void {
  if (canManageAccount(actor.role, "member") && owner.disabledAt !== null) return;
  if (!isMember) throw workspaceNotFound();
  throw new ServiceError("forbidden", "Only the workspace's owner can do that");
}

/** Who could own a workspace whose owner is turned off, for the server's owner and admins. */
export async function listOwnerCandidates(
  db: Db,
  workspaceId: string,
  opts: WorkspaceActor,
): Promise<{ id: string; username: string }[]> {
  return await platformTransaction(db, async (tx) => {
    const ownerId = await ownerIdOf(tx, workspaceId);
    const locked = await lockUsers(tx, ownerId === null ? [opts.actorId] : [opts.actorId, ownerId]);
    const actor = actorOf(locked, opts.actorId);
    const owner = ownerId === null ? undefined : locked.get(ownerId);
    if (!owner) throw workspaceNotFound();
    const isMember = (await rolesIn(tx, workspaceId, [actor.id])).has(actor.id);
    assertMayReplaceOwner(actor, owner, isMember);
    return await tx
      .select({ id: users.id, username: users.username })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), isNull(users.disabledAt)))
      .orderBy(asc(users.username));
  });
}

/**
 * Hands a workspace to one of its members; the owner so far becomes an admin. The owner does this,
 * or the server's owner or an admin when the owner's account is turned off.
 */
export async function transferWorkspace(
  db: Db,
  workspaceId: string,
  toUserId: string,
  opts: WorkspaceActor,
): Promise<{ ownerId: string; previousOwnerId: string }> {
  const now = opts.now ?? new Date();
  return await platformTransaction(db, async (tx) => {
    const seenOwnerId = await ownerIdOf(tx, workspaceId);
    const isMember = (await rolesIn(tx, workspaceId, [toUserId])).has(toUserId);
    const locked = await lockUsers(tx, [
      opts.actorId,
      ...(seenOwnerId === null ? [] : [seenOwnerId]),
      ...(isMember ? [toUserId] : []),
    ]);
    const actor = actorOf(locked, opts.actorId);
    const workspace = await lockWorkspace(tx, workspaceId, "change");
    const roles = await rolesIn(tx, workspaceId, [actor.id, toUserId]);
    const ownerId = await ownerIdOf(tx, workspaceId);
    if (!workspace || ownerId === null) throw workspaceNotFound();
    if (ownerId === actor.id) {
      if (workspace.archivedAt !== null) throw workspaceArchived();
    } else {
      const owner = locked.get(ownerId);
      // Another change of owner came first; the account that owns it now is not locked.
      if (!owner) throw new ServiceError("conflict", "The owner has just changed. Try again");
      assertMayReplaceOwner(actor, owner, roles.has(actor.id));
    }
    const target = locked.get(toUserId);
    if (!target || !roles.has(toUserId)) throw personNotFound();
    if (toUserId === ownerId) throw new ServiceError("conflict", "That person already owns the workspace");
    if (target.disabledAt !== null) throw new ServiceError("conflict", "That account is disabled");
    const setRole = (userId: string, role: UserRole) =>
      tx
        .update(workspaceMembers)
        .set({ role })
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
    // One owner at any moment, so the old one steps down first.
    await setRole(ownerId, "admin");
    await setRole(toUserId, "owner");
    await revokeInvitesBeyond(tx, { workspaceId, userId: ownerId, role: "admin" }, now);
    return { ownerId: toUserId, previousOwnerId: ownerId };
  });
}
