import { closeDb, type Db, openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { createInvite, revokeInvite } from "./invites";
import { acceptLink, joinWithInvite } from "./links";
import { InvalidLinkError } from "./linkTokens";
import { changeMemberRole, leaveWorkspace, removeWorkspaceMember } from "./members";
import { TEST_COST as cost, insertPerson, insertWorkspace, memberRoles } from "./testing";
import { createApiToken, verifyApiToken } from "./tokens";
import { updateUserAdmin } from "./users";
import { ownerIdOf } from "./workspaceAccess";
import { addWorkspaceMember, setWorkspaceArchived, transferWorkspace } from "./workspaces";

const T0 = new Date("2026-01-02T03:04:05.000Z");
const ROUNDS = 12;

async function setup() {
  const { url } = await useTestDb();
  // Two that run side by side need two connections, and a held one must not take the last.
  const db = await openDb(url, { max: 8, skipMigrations: true, allowExitOnIdle: true });
  onTestFinished(() => closeDb(db));
  const a = await insertWorkspace(db, "a");
  const people = {
    root: await insertPerson(db, "root", { serverRole: "owner" }),
    owner: await insertPerson(db, "owner1", { in: { [a]: "owner" } }),
    admin: await insertPerson(db, "admin", { in: { [a]: "admin" } }),
    member: await insertPerson(db, "member", { in: { [a]: "member" } }),
    outsider: await insertPerson(db, "outsider"),
  };
  return { db, a, ...people };
}

const as = (user: { id: string }) => ({ actorId: user.id, now: T0 });

/** Runs `first` and keeps it uncommitted until `second` waits for it, then lets both finish. */
async function race(db: Db, first: (db: Db) => Promise<unknown>, second: (db: Db) => Promise<unknown>) {
  let other: Promise<PromiseSettledResult<unknown>[]> | undefined;
  await db.transaction(async (tx) => {
    await first(tx as unknown as Db);
    other = Promise.allSettled([second(db)]);
    const state = await Promise.race([
      other.then(() => "done"),
      new Promise((resolve) => setTimeout(() => resolve("waits"), 150)),
    ]);
    // Without a wait the second did not see what the first was doing.
    expect(state).toBe("waits");
  });
  const [result] = (await other) ?? [];
  if (!result) throw new Error("the second did not run");
  return result.status === "fulfilled" ? "done" : (result.reason as { code?: string; name: string });
}

/** What must hold after anything: one owner, and nobody keeps a key or an open link without the right. */
async function checkWorkspace(db: Db, workspaceId: string) {
  const roles = await memberRoles(db, workspaceId);
  expect(Object.values(roles).filter((role) => role === "owner")).toHaveLength(1);
  const names = new Map((await db.select().from(schema.users)).map((user) => [user.id, user.username]));
  const keys = await db.select().from(schema.apiTokens).where(isNull(schema.apiTokens.revokedAt));
  for (const key of keys) expect(roles).toHaveProperty([names.get(key.userId) ?? ""]);
  const links = await db
    .select()
    .from(schema.workspaceInvites)
    .where(and(isNull(schema.workspaceInvites.usedAt), isNull(schema.workspaceInvites.revokedAt)));
  for (const link of links) {
    const maker = roles[names.get(link.createdByUserId) ?? ""];
    expect(["owner", ...(link.role === "member" ? ["admin"] : [])]).toContain(maker);
  }
  return roles;
}

describe("a link being used", () => {
  const person = { username: "new", email: "new@example.com", password: "new password" };
  const invalid = expect.objectContaining({ name: "InvalidLinkError" });

  it.each([
    ["is stopped", "revoke"],
    ["loses its maker", "remove"],
    ["has a maker who is made a member", "demote"],
    ["has a maker who is turned off", "disable"],
    ["leads to a workspace that is archived", "archive"],
  ])("fails when it %s first, and does not come back when it is used first", async (_name, what) => {
    const { db, a, root, owner, admin, outsider } = await setup();
    const make = () => createInvite(db, { workspaceId: a, role: "member" }, T0, as(admin));
    const end = (id: string) => (db: Db) => {
      const target = { workspaceId: a, userId: admin.id };
      if (what === "revoke") return revokeInvite(db, { workspaceId: a, id }, T0, as(owner));
      if (what === "remove") return removeWorkspaceMember(db, target, as(owner));
      if (what === "demote") return changeMemberRole(db, { ...target, role: "member" }, as(owner));
      if (what === "disable") return updateUserAdmin(db, admin.id, { disabled: true }, as(root));
      return setWorkspaceArchived(db, a, true, as(owner));
    };
    const used = await make();
    const last = await make();
    // Used first: whoever joined stays, and the link is not both used and stopped.
    expect(await race(db, (tx) => joinWithInvite(tx, used.token, outsider.id, T0), end(used.record.id))).toBe(
      "done",
    );
    expect((await checkWorkspace(db, a)).outsider).toBe("member");

    if (what !== "revoke") return;
    expect(
      await race(db, end(last.record.id), (db) => acceptLink(db, last.token, person, T0, { cost })),
    ).toEqual(invalid);
    expect(await db.select().from(schema.users)).toHaveLength(5);
  });

  it.each(["remove", "demote", "disable", "archive"])(
    "finds nothing when its right goes first: %s",
    async (what) => {
      const { db, a, root, owner, admin, outsider } = await setup();
      const { token } = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(admin));
      const target = { workspaceId: a, userId: admin.id };
      const end = (db: Db) => {
        if (what === "remove") return removeWorkspaceMember(db, target, as(owner));
        if (what === "demote") return changeMemberRole(db, { ...target, role: "member" }, as(owner));
        if (what === "disable") return updateUserAdmin(db, admin.id, { disabled: true }, as(root));
        return setWorkspaceArchived(db, a, true, as(owner));
      };
      expect(await race(db, end, (db) => joinWithInvite(db, token, outsider.id, T0))).toBeInstanceOf(
        InvalidLinkError,
      );
      expect(await checkWorkspace(db, a)).not.toHaveProperty("outsider");
    },
  );

  it("makes one account when two new people use it at once", async () => {
    const { db, a, owner } = await setup();
    const { token, record } = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(owner));
    const other = { username: "late", email: "late@example.com", password: "late password" };
    const accept = (input: typeof person) => (db: Db) => acceptLink(db, token, input, T0, { cost });
    expect(await race(db, accept(person), accept(other))).toEqual(invalid);
    const roles = await checkWorkspace(db, a);
    expect(roles.new).toBe("member");
    expect(roles).not.toHaveProperty("late");
    // The late one has no account either, and the link says whose it was.
    const accounts = await db.select().from(schema.users);
    expect(accounts).toHaveLength(6);
    const [invite] = await db.select().from(schema.workspaceInvites);
    const id = accounts.find((account) => account.username === "new")?.id;
    expect(invite).toMatchObject({ id: record.id, usedAt: T0.toISOString(), usedByUserId: id });
  });

  it("lets in one of many who use it at once, and joins somebody with two links once", async () => {
    const { db, a, owner, outsider } = await setup();
    const make = () => createInvite(db, { workspaceId: a, role: "member" }, T0, as(owner));
    const crowd = await Promise.all(["p1", "p2", "p3", "p4", "p5"].map((name) => insertPerson(db, name)));
    const { token } = await make();
    const joined = await Promise.allSettled(crowd.map((user) => joinWithInvite(db, token, user.id, T0)));
    expect(joined.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(Object.keys(await checkWorkspace(db, a))).toHaveLength(4);

    const links = [await make(), await make()];
    const twice = await Promise.allSettled(
      links.map((link) => joinWithInvite(db, link.token, outsider.id, T0)),
    );
    expect(twice.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const left = await db
      .select()
      .from(schema.workspaceInvites)
      .where(isNull(schema.workspaceInvites.usedAt));
    expect(left).toHaveLength(1);
  });
});

describe("two changes at once", () => {
  it("make one of two people the owner, never both or none", async () => {
    const { db, a, owner, admin, member } = await setup();
    const give = (to: { id: string }) => (db: Db) => transferWorkspace(db, a, to.id, as(owner));
    expect(await race(db, give(admin), give(member))).toMatchObject({ code: "conflict" });
    await expect(give(member)(db)).rejects.toMatchObject({ code: "forbidden" });
    expect(await checkWorkspace(db, a)).toEqual({ owner1: "admin", admin: "owner", member: "member" });
  });

  it("keep one owner when the server names one while the old one comes back", async () => {
    const { db, a, root, owner, admin, member } = await setup();
    const name = (db: Db) => transferWorkspace(db, a, admin.id, as(root));
    const on = (db: Db) => updateUserAdmin(db, owner.id, { disabled: false }, as(root));
    await updateUserAdmin(db, owner.id, { disabled: true }, as(root));
    expect(await race(db, on, name)).toMatchObject({ code: "not_found" });
    expect((await checkWorkspace(db, a)).owner1).toBe("owner");
    await updateUserAdmin(db, owner.id, { disabled: true }, as(root));
    expect(await race(db, name, (db) => transferWorkspace(db, a, member.id, as(root)))).toMatchObject({
      code: "conflict",
    });
    expect((await checkWorkspace(db, a)).admin).toBe("owner");
  });

  it.each(["turned off", "removed"])(
    "never let a server admin in when the last member is %s at the same time",
    async (what) => {
      const { db, a, root, owner, admin, member, outsider } = await setup();
      const boss = await insertPerson(db, "boss", { serverRole: "admin" });
      await updateUserAdmin(db, admin.id, { disabled: true }, as(root));
      const target = { workspaceId: a, userId: member.id };
      const end = (db: Db) =>
        what === "removed"
          ? removeWorkspaceMember(db, target, as(owner))
          : updateUserAdmin(db, member.id, { disabled: true }, as(boss));
      const off = (db: Db) => updateUserAdmin(db, owner.id, { disabled: true }, as(boss));
      const give = (to: { id: string }, by: { id: string }) => (db: Db) =>
        transferWorkspace(db, a, to.id, as(by));

      // The member is gone first: they cannot get it, and it does not fall to the admin or a friend.
      const both = async (db: Db) => {
        await end(db);
        await off(db);
      };
      expect(await race(db, both, give(member, boss))).toMatchObject({
        code: what === "removed" ? "forbidden" : "conflict",
      });
      for (const to of [boss, outsider]) {
        await expect(give(to, boss)(db)).rejects.toMatchObject({ code: "forbidden" });
      }
      expect((await checkWorkspace(db, a)).owner1).toBe("owner");
      // The server's owner can still save it.
      await give(outsider, root)(db);
      expect((await checkWorkspace(db, a)).outsider).toBe("owner");
    },
  );

  it("give it to the last member when that comes first, and then nobody can take it from them", async () => {
    const { db, a, root, owner, admin, member, outsider } = await setup();
    const boss = await insertPerson(db, "boss", { serverRole: "admin" });
    for (const { id } of [owner, admin]) await updateUserAdmin(db, id, { disabled: true }, as(root));
    const give = (db: Db) => transferWorkspace(db, a, member.id, as(boss));
    const off = (db: Db) => updateUserAdmin(db, member.id, { disabled: true }, as(boss));
    expect(await race(db, give, off)).toBe("done");
    expect((await checkWorkspace(db, a)).member).toBe("owner");
    for (const to of [boss, outsider]) {
      await expect(transferWorkspace(db, a, to.id, as(boss))).rejects.toMatchObject({ code: "forbidden" });
    }
  });

  it("do not hand the workspace to somebody who is just removed or leaves", async () => {
    const { db, a, owner, admin, member } = await setup();
    const give = (to: { id: string }) => (db: Db) => transferWorkspace(db, a, to.id, as(owner));
    const target = { workspaceId: a, userId: member.id };
    const remove = (db: Db) => removeWorkspaceMember(db, target, as(owner));
    expect(await race(db, remove, give(member))).toMatchObject({ code: "not_found" });
    expect(await race(db, give(admin), (db) => leaveWorkspace(db, a, as(admin)))).toMatchObject({
      code: "forbidden",
    });
    expect(await checkWorkspace(db, a)).toEqual({ owner1: "admin", admin: "owner" });
  });

  it("leave somebody alone who joins while their removal waits for its locks", async () => {
    const { db, a, owner, outsider } = await setup();
    const target = { workspaceId: a, userId: outsider.id };
    // The removal has looked them up and found nobody, and waits for the row of whoever asked for it.
    const holdOwner = (tx: Db) =>
      tx.select().from(schema.users).where(eq(schema.users.id, owner.id)).for("no key update");
    const removed = await race(
      db,
      async (tx) => {
        await holdOwner(tx);
      },
      async (db) => {
        const removal = Promise.allSettled([removeWorkspaceMember(db, target, as(owner))]);
        await new Promise((resolve) => setTimeout(resolve, 50));
        const joined = Promise.allSettled([addWorkspaceMember(db, { ...target, role: "member" }, T0)]);
        const [[join], [result]] = await Promise.all([joined, removal]);
        expect(join?.status).toBe("fulfilled");
        if (result?.status === "rejected") throw result.reason;
      },
    );
    expect(removed).toMatchObject({ code: "not_found" });
    expect(await checkWorkspace(db, a)).toHaveProperty("outsider", "member");
  });

  it("pause a key made just before the workspace is archived, until it is brought back", async () => {
    const { db, a, owner, member } = await setup();
    const key = (db: Db) => createApiToken(db, { userId: member.id, workspaceId: a }, "agent", T0);
    const archive = (db: Db) => setWorkspaceArchived(db, a, true, as(owner));
    let raw = "";
    const made = async (db: Db) => {
      raw = (await key(db)).token;
    };
    expect(await race(db, made, archive)).toBe("done");
    expect(await verifyApiToken(db, raw, T0)).toBeNull();
    await expect(key(db)).rejects.toMatchObject({ code: "workspace_archived" });
    await setWorkspaceArchived(db, a, false, as(owner));
    expect(await verifyApiToken(db, raw, T0)).toMatchObject({ userId: member.id });
    // Being removed is what ends it for good.
    await removeWorkspaceMember(db, { workspaceId: a, userId: member.id }, as(owner));
    expect(await verifyApiToken(db, raw, T0)).toBeNull();
  });

  it("never block each other for good, whatever happens together", async () => {
    const { db, a, root, owner, admin, member, outsider } = await setup();
    for (let round = 0; round < ROUNDS; round += 1) {
      const ownerNow = { id: String(await ownerIdOf(db, a)) };
      const { token } = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(ownerNow));
      const [first, second] = [owner, admin].filter((user) => user.id !== ownerNow.id);
      const target = { workspaceId: a, userId: member.id };
      const results = await Promise.allSettled([
        transferWorkspace(db, a, (first ?? admin).id, as(ownerNow)),
        changeMemberRole(db, { ...target, role: "admin" }, as(ownerNow)),
        removeWorkspaceMember(db, target, as(admin)),
        createApiToken(db, { userId: member.id, workspaceId: a }, `agent ${round}`, T0),
        joinWithInvite(db, token, outsider.id, T0),
        createInvite(db, { workspaceId: a, role: "admin" }, T0, as(ownerNow)),
        updateUserAdmin(db, outsider.id, { username: `outsider${round}` }, as(root)),
        leaveWorkspace(db, a, as(second ?? outsider)),
      ]);
      for (const result of results) {
        if (result.status === "rejected") {
          expect(["forbidden", "not_found", "conflict", "invalid"], String(result.reason)).toContain(
            (result.reason as { code?: string }).code,
          );
        }
      }
      await checkWorkspace(db, a);
      // Everybody is back for the next round.
      const roles = await memberRoles(db, a);
      for (const user of [owner, admin, member]) {
        if (roles[user.username]) continue;
        const keeper = { id: String(await ownerIdOf(db, a)) };
        const back = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(keeper));
        await joinWithInvite(db, back.token, user.id, T0);
      }
    }
  }, 30_000);
});
