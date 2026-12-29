import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { acceptUserLink, createUserLink } from "./links";
import { bootstrapUser, bootstrapUserWithSession, createUser, updateUserAdmin } from "./users";

const cost = 2 ** 10;
const T0 = new Date("2026-01-02T03:04:05.000Z");

async function setup() {
  const { db } = await useTestDb();
  const owner = await bootstrapUser(
    db,
    { username: "root", email: "root@example.com", password: "root password" },
    { cost, now: T0 },
  );
  if (!owner) throw new Error("owner missing");
  const add = (username: string, role: string) =>
    createUser(
      db,
      { username, email: `${username}@example.com`, password: `${username} password`, role },
      { actorId: owner.id, cost, now: T0 },
    );
  return { db, owner, add };
}

/** Everybody's role on the account and in the workspace, by username. */
async function rolesOf(db: Db) {
  const rows = await db
    .select({ name: schema.users.username, account: schema.users.role, member: schema.workspaceMembers.role })
    .from(schema.users)
    .leftJoin(schema.workspaceMembers, eq(schema.workspaceMembers.userId, schema.users.id));
  return Object.fromEntries(rows.map((row) => [row.name, [row.account, row.member]]));
}

describe("workspace membership", () => {
  it("makes one workspace with the first account as owner", async () => {
    const { db } = await setup();
    expect(await db.select().from(schema.workspaces)).toMatchObject([
      { slug: "workspace", timezone: null, defaultStages: null, archivedAt: null },
    ]);
    expect(await rolesOf(db)).toEqual({ root: ["owner", "owner"] });
  });

  it("makes it once when two setups run at the same time", async () => {
    const { db } = await useTestDb();
    const results = await Promise.all(
      ["one", "two"].map((username) =>
        bootstrapUserWithSession(
          db,
          { username, email: `${username}@example.com`, password: "some password" },
          T0,
          { cost },
        ),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(schema.workspaces)).toHaveLength(1);
    expect(await db.select().from(schema.workspaceMembers)).toHaveLength(1);
  });

  it("adds typed and invited accounts with their role", async () => {
    const { db, owner, add } = await setup();
    await add("typed", "admin");
    const link = await createUserLink(db, { kind: "invite", role: "member" }, T0, { actorId: owner.id });
    const input = { username: "typed", email: "invited@example.com", password: "invited password" };
    await expect(acceptUserLink(db, link.token, input, T0, { cost })).rejects.toMatchObject({
      code: "conflict",
    });
    await acceptUserLink(db, link.token, { ...input, username: "invited" }, T0, { cost });
    expect(await rolesOf(db)).toEqual({
      root: ["owner", "owner"],
      typed: ["admin", "admin"],
      invited: ["member", "member"],
    });
    expect(await db.select().from(schema.workspaceMembers)).toHaveLength(3);
  });

  it("changes both roles together or neither", async () => {
    const { db, owner, add } = await setup();
    const alex = await add("alex", "member");
    await updateUserAdmin(db, alex.id, { role: "admin" }, { actorId: owner.id });
    expect((await rolesOf(db)).alex).toEqual(["admin", "admin"]);
    await updateUserAdmin(db, alex.id, { username: "sam", disabled: true }, { actorId: owner.id });
    expect((await rolesOf(db)).sam).toEqual(["admin", "admin"]);

    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, alex.id));
    await expect(
      updateUserAdmin(db, alex.id, { role: "member" }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect((await rolesOf(db)).sam).toEqual(["admin", null]);
  });
});
