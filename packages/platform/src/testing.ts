import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import { type UserRole, users, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { changeMemberRole } from "./members";
import { createUser, type User, updateUserAdmin, userFromRow } from "./users";
import { addWorkspaceMember } from "./workspaces";

/** Helpers for tests. */

export const TEST_COST = 2 ** 10;

/** The workspace that came with the first account. */
export async function onlyWorkspaceId(db: Db): Promise<string> {
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .orderBy(workspaces.createdAt)
    .limit(1);
  if (!row) throw new Error("workspace missing");
  return row.id;
}

/** Adds an account as `actor`, with the same role on the server as in the first workspace. */
export async function addWithBothRoles(
  db: Db,
  input: { username: string; email: string; password: string; role: string },
  opts: { actorId: string; now?: Date },
): Promise<User> {
  const { role, ...account } = input;
  const user = await createUser(
    db,
    { ...account, workspace: { id: await onlyWorkspaceId(db), role } },
    { ...opts, cost: TEST_COST },
  );
  if (input.role === "member") return user;
  return await updateUserAdmin(db, user.id, { role: input.role }, opts);
}

/** Puts an account in the database, without a password that works, in the workspaces given. */
export async function insertPerson(
  db: Db,
  username: string,
  opts: { serverRole?: UserRole; in?: Record<string, UserRole>; disabled?: boolean } = {},
): Promise<User> {
  const [row] = await db
    .insert(users)
    .values({
      id: `${username}-${randomUUID()}`,
      username,
      email: `${username}@example.com`,
      passwordHash: "unused",
      role: opts.serverRole ?? "member",
      disabledAt: opts.disabled ? "2026-01-01T00:00:00.000Z" : null,
    })
    .returning();
  if (!row) throw new Error("account missing");
  for (const [workspaceId, role] of Object.entries(opts.in ?? {})) {
    await addWorkspaceMember(db, { workspaceId, userId: row.id, role }, new Date());
  }
  return userFromRow(row);
}

export async function insertWorkspace(db: Db, slug: string, archived = false): Promise<string> {
  const [row] = await db
    .insert(workspaces)
    .values({ id: `ws-${slug}`, slug, name: slug, archivedAt: archived ? "2026-01-01T00:00:00.000Z" : null })
    .returning();
  if (!row) throw new Error("workspace missing");
  return row.id;
}

/** Everybody's role in a workspace, by username. */
export async function memberRoles(db: Db, workspaceId: string): Promise<Record<string, UserRole>> {
  const rows = await db.select().from(workspaceMembers);
  const people = new Map((await db.select().from(users)).map((user) => [user.id, user.username]));
  return Object.fromEntries(
    rows
      .filter((row) => row.workspaceId === workspaceId)
      .map((row) => [people.get(row.userId) ?? row.userId, row.role]),
  );
}

/** Changes the role on the server and in the first workspace. */
export async function setBothRoles(
  db: Db,
  userId: string,
  role: string,
  opts: { actorId: string; now?: Date },
): Promise<void> {
  await updateUserAdmin(db, userId, { role }, opts);
  await changeMemberRole(db, { workspaceId: await onlyWorkspaceId(db), userId, role }, opts);
}
