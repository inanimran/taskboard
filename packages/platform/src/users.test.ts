import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createInvite, revokeInvite } from "./invites";
import { createResetLink, revokeResetLink } from "./resetLinks";
import { canManageAccount, canManageMember } from "./roles";
import { createSession, validateSession } from "./sessions";
import { addWithBothRoles, onlyWorkspaceId, setBothRoles, TEST_COST } from "./testing";
import { createApiToken, revokeAnyApiToken, verifyApiToken } from "./tokens";
import {
  adminSetUserPassword,
  bootstrapUser,
  bootstrapUserWithSession,
  createUser,
  getUser,
  listUsers,
  lockUsers,
  loginThrottleKey,
  resolveScryptCost,
  setUserCredentials,
  type User,
  updateUserAdmin,
  validateUsername,
  verifyLoginWithHash,
  verifyPasswordById,
} from "./users";

const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

async function setup(): Promise<{ db: Db; owner: User }> {
  const db = await newDb();
  const owner = await bootstrapUser(
    db,
    { username: "root", email: "owner@example.com", password: "owner password" },
    { cost: TEST_COST },
  );
  if (!owner) throw new Error("owner missing");
  return { db, owner };
}

async function addUser(db: Db, actor: User, username: string, role: string): Promise<User> {
  return await addWithBothRoles(
    db,
    { username, email: `${username}@example.com`, password: `${username} password`, role },
    { actorId: actor.id },
  );
}

describe("users", () => {
  it("bootstraps the first account as the single owner and stores a scrypt hash", async () => {
    const db = await newDb();

    expect(
      await bootstrapUser(
        db,
        { username: "alex", email: "alex@example.com", password: "first-password" },
        { cost: TEST_COST },
      ),
    ).toMatchObject({ username: "alex", email: "alex@example.com", role: "owner" });
    expect(
      await bootstrapUser(
        db,
        { username: "other", email: "other@example.com", password: "second-password" },
        { cost: TEST_COST },
      ),
    ).toBeNull();

    const rows = await db.select().from(schema.users);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.username).toBe("alex");
    expect(rows[0]?.passwordHash).not.toContain("first-password");
    expect(rows[0]?.passwordHash.startsWith(`scrypt$${TEST_COST}$8$1$`)).toBe(true);
  });

  it("logs in with the right password and rejects the wrong one", async () => {
    const db = await newDb();
    await bootstrapUser(
      db,
      { username: "Alex", email: "alex@example.com", password: "correct horse" },
      { cost: TEST_COST },
    );

    expect(await verifyLoginWithHash(db, "alex", "wrong password", { cost: TEST_COST })).toBeNull();
    expect(await verifyLoginWithHash(db, "nobody", "correct horse", { cost: TEST_COST })).toBeNull();

    const user = (await verifyLoginWithHash(db, "alex", "correct horse", { cost: TEST_COST }))?.user;
    expect(user).toMatchObject({ username: "alex", role: "owner" });
    expect(user).not.toHaveProperty("displayName");
    expect(user).not.toHaveProperty("passwordHash");
    expect(await getUser(db, user?.id ?? "missing")).toEqual(user);
    expect(await getUser(db, "missing")).toBeNull();
  });

  it("keys sign-in throttle buckets briefly for unknown names and by account id for real ones", async () => {
    const { db, owner } = await setup();
    const longKey = await loginThrottleKey(db, "x".repeat(10_000));
    expect(longKey.length).toBeLessThan(100);
    expect(longKey.startsWith("user:")).toBe(false);
    expect(await loginThrottleKey(db, "  ALICE ")).toBe(await loginThrottleKey(db, "alice"));
    expect(await loginThrottleKey(db, "alice")).not.toBe(await loginThrottleKey(db, "bob"));
    const byUsername = await loginThrottleKey(db, "root");
    expect(byUsername).toBe(`user:${owner.id}`);
    expect(await loginThrottleKey(db, " OWNER@example.com ")).toBe(byUsername);
  });

  it("creates only one owner when two bootstraps run in parallel", async () => {
    const db = await newDb();
    const results = await Promise.all([
      bootstrapUser(
        db,
        { username: "alex", email: "alex@example.com", password: "first-password" },
        { cost: TEST_COST },
      ),
      bootstrapUser(
        db,
        { username: "other", email: "other@example.com", password: "second-password" },
        { cost: TEST_COST },
      ),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const rows = await db.select().from(schema.users);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.role).toBe("owner");
  });

  it("enforces exactly one owner in the database and never gives or changes that role", async () => {
    const { db, owner } = await setup();
    await expect(
      db.insert(schema.users).values({
        id: "second-owner",
        username: "second",
        email: "second@example.com",
        passwordHash: "unused",
        role: "owner",
      }),
    ).rejects.toThrow();
    await expect(
      createUser(
        db,
        {
          username: "second",
          email: "second@example.com",
          password: "password123",
          role: "owner",
          workspaceId: await onlyWorkspaceId(db),
        },
        { actorId: owner.id, cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "forbidden", message: "The owner role can't be given" });
    await expect(
      updateUserAdmin(db, owner.id, { role: "admin" }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "You can't change this account" });
    await expect(
      updateUserAdmin(db, owner.id, { role: "owner" }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "The owner role can't be given" });
    await expect(
      updateUserAdmin(db, owner.id, { disabled: true }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      bootstrapUserWithSession(
        db,
        { username: "other", email: "other@example.com", password: "correct horse" },
        new Date(),
        { cost: TEST_COST },
      ),
    ).resolves.toBeNull();
  });

  it("applies the account and member management rules to every account role", () => {
    for (const rule of [canManageAccount, canManageMember]) {
      expect(rule("owner", "admin")).toBe(true);
      expect(rule("owner", "member")).toBe(true);
      expect(rule("owner", "owner")).toBe(false);
      expect(rule("admin", "member")).toBe(true);
      expect(rule("admin", "admin")).toBe(false);
      expect(rule("admin", "owner")).toBe(false);
      for (const target of ["owner", "admin", "member"] as const) {
        expect(rule("member", target)).toBe(false);
        expect(rule(null, target)).toBe(false);
      }
      expect(rule("owner", null)).toBe(false);
    }
  });

  it("applies the ASCII username rule and exact message", async () => {
    const db = await newDb();
    await bootstrapUser(
      db,
      { username: "Alex", email: "alex@example.com", password: "correct horse" },
      { cost: TEST_COST },
    );
    const user = (await verifyLoginWithHash(db, "alex", "correct horse", { cost: TEST_COST }))?.user;
    if (!user) throw new Error("login should verify");
    expect(
      await setUserCredentials(db, user.id, { username: "  New_Name-1.2  " }, { cost: TEST_COST }),
    ).toMatchObject({
      username: "new_name-1.2",
    });
    for (const bad of [
      "alex smith",
      "a".repeat(51),
      "bad\u0000name",
      "name@example.com",
      "token:name",
      "bad\u200bname",
      "jos\u00e9",
      "\uff41\uff4c\uff45\uff58",
      "system",
      "SYSTEM",
    ]) {
      await expect(
        setUserCredentials(db, user.id, { username: bad }, { cost: TEST_COST }),
        JSON.stringify(bad),
      ).rejects.toThrow();
      if (bad !== "a".repeat(51) && !/^\s*$/.test(bad)) {
        try {
          validateUsername(bad);
        } catch (err) {
          if (bad.toLowerCase() !== "system") {
            expect((err as Error).message, JSON.stringify(bad)).toBe(
              "Use only the letters a to z, numbers, dots, dashes and underscores",
            );
          }
        }
      }
    }
    await expect(
      bootstrapUser(await newDb(), {
        username: "bad name",
        email: "bad@example.com",
        password: "correct horse",
      }),
    ).rejects.toThrow();
    await expect(
      bootstrapUser(await newDb(), {
        username: "system",
        email: "system@example.com",
        password: "correct horse",
      }),
    ).rejects.toThrow();
  });

  it("reserves me, unassigned, none and owner as usernames", async () => {
    for (const name of ["me", "ME", " unassigned ", "Unassigned", "none", "NONE", " owner ", "Owner"]) {
      expect(() => validateUsername(name), JSON.stringify(name)).toThrow(/username cannot be/);
    }
    expect(validateUsername("  Alice ")).toBe("alice");
    const { db, owner } = await setup();
    await expect(
      createUser(
        db,
        {
          username: "me",
          email: "me@example.com",
          password: "correct horse",
          role: "member",
          workspaceId: await onlyWorkspaceId(db),
        },
        { actorId: owner.id, cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      updateUserAdmin(db, owner.id, { username: "unassigned" }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("updates only the given account and lists accounts oldest first", async () => {
    const db = await newDb();
    const first = await bootstrapUser(
      db,
      { username: "alex", email: "alex@example.com", password: "correct horse" },
      { cost: TEST_COST },
    );
    if (!first) throw new Error("bootstrap should create an account");
    await db.insert(schema.users).values({
      id: "second-user",
      username: "blair",
      email: "blair@example.com",
      passwordHash: "unused",
    });
    expect((await listUsers(db)).map((user) => user.username)).toEqual(["alex", "blair"]);

    await expect(
      setUserCredentials(db, "second-user", { username: "ALEX" }, { cost: TEST_COST }),
    ).rejects.toMatchObject({ code: "conflict", message: "That username is already taken" });

    const renamed = await setUserCredentials(db, "second-user", { username: "casey" }, { cost: TEST_COST });
    expect(renamed.username).toBe("casey");
    expect((await getUser(db, first.id))?.username).toBe("alex");
    expect((await getUser(db, "second-user"))?.username).toBe("casey");
  });

  it("validates and normalizes emails, signs in by email, and names the taken field", async () => {
    const { db, owner } = await setup();
    expect(owner.email).toBe("owner@example.com");
    expect(
      (await verifyLoginWithHash(db, "OWNER@example.com", "owner password", { cost: TEST_COST }))?.user,
    ).toMatchObject({ id: owner.id });

    for (const bad of [
      "",
      "alex",
      "alex@",
      "@example.com",
      "alex@example",
      "alex@example.c",
      "alex smith@example.com",
      "alex@@example.com",
      `${"a".repeat(65)}@example.com`,
      `${"a".repeat(250)}@example.com`,
    ]) {
      await expect(
        createUser(
          db,
          {
            username: "other",
            email: bad,
            password: "correct horse",
            role: "member",
            workspaceId: await onlyWorkspaceId(db),
          },
          { actorId: owner.id, cost: TEST_COST },
        ),
      ).rejects.toThrow();
    }

    await expect(
      createUser(
        db,
        {
          username: "ROOT",
          email: "new@example.com",
          password: "correct horse",
          role: "member",
          workspaceId: await onlyWorkspaceId(db),
        },
        { actorId: owner.id, cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "conflict", message: "That username is already taken" });
    await expect(
      createUser(
        db,
        {
          username: "other",
          email: "OWNER@example.com",
          password: "correct horse",
          role: "member",
          workspaceId: await onlyWorkspaceId(db),
        },
        { actorId: owner.id, cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "conflict", message: "That email is already taken" });
    await expect(
      setUserCredentials(db, owner.id, { email: "other@example.com" }, { cost: TEST_COST }),
    ).resolves.toMatchObject({ email: "other@example.com" });
    await createUser(
      db,
      {
        username: "blair",
        email: "blair@example.com",
        password: "correct horse",
        role: "member",
        workspaceId: await onlyWorkspaceId(db),
      },
      { actorId: owner.id, cost: TEST_COST },
    );
    await expect(
      setUserCredentials(db, owner.id, { email: "BLAIR@example.com" }, { cost: TEST_COST }),
    ).rejects.toMatchObject({ code: "conflict", message: "That email is already taken" });
  });

  it("lets the owner manage admins and members, and an admin manage members only", async () => {
    const { db, owner } = await setup();
    const admin = await addUser(db, owner, "admin", "admin");
    const member = await addUser(db, owner, "member", "member");
    const otherAdmin = await addUser(db, owner, "other", "admin");

    await expect(addUser(db, admin, "admin2", "admin")).rejects.toMatchObject({
      code: "forbidden",
      message: "Only the owner can do that",
    });
    await expect(
      updateUserAdmin(db, member.id, { role: "admin" }, { actorId: admin.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "Only the owner can do that" });
    await expect(
      updateUserAdmin(db, otherAdmin.id, { username: "renamed" }, { actorId: admin.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "Only the owner can do that" });
    await expect(
      updateUserAdmin(db, owner.id, { username: "renamed" }, { actorId: admin.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "You can't change this account" });
    await expect(
      updateUserAdmin(db, member.id, { username: "renamed" }, { actorId: member.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "Only an admin can do that" });

    const adminRenamed = await updateUserAdmin(db, member.id, { username: "renamed" }, { actorId: admin.id });
    expect(adminRenamed.username).toBe("renamed");
    const ownerChanged = await updateUserAdmin(
      db,
      otherAdmin.id,
      { username: "other-renamed" },
      { actorId: owner.id },
    );
    expect(ownerChanged.username).toBe("other-renamed");
    const promoted = await updateUserAdmin(db, member.id, { role: "admin" }, { actorId: owner.id });
    expect(promoted.role).toBe("admin");
    const demoted = await updateUserAdmin(db, member.id, { role: "member" }, { actorId: owner.id });
    expect(demoted.role).toBe("member");
  });

  it("revokes open links made by a disabled or demoted account and keeps owner safe", async () => {
    const { db, owner } = await setup();
    const admin = await addUser(db, owner, "admin", "admin");
    const member = await addUser(db, owner, "member", "member");
    const adminLink = await createInvite(
      db,
      { workspaceId: await onlyWorkspaceId(db), role: "member" },
      new Date(),
      {
        actorId: admin.id,
      },
    );
    const memberReset = await createResetLink(db, member.id, new Date(), {
      actorId: admin.id,
    });
    await setBothRoles(db, admin.id, "member", { actorId: owner.id });
    const openAfterDemote = await revokeInvite(
      db,
      { workspaceId: await onlyWorkspaceId(db), id: adminLink.record.id },
      new Date(),
      { actorId: owner.id },
    );
    expect(openAfterDemote).toBeNull();
    expect(await revokeResetLink(db, memberReset.record.id, new Date(), { actorId: owner.id })).toBeNull();

    await setBothRoles(db, admin.id, "admin", { actorId: owner.id });
    const second = await createInvite(
      db,
      { workspaceId: await onlyWorkspaceId(db), role: "member" },
      new Date(),
      {
        actorId: admin.id,
      },
    );
    await updateUserAdmin(db, admin.id, { disabled: true }, { actorId: owner.id });
    expect(
      await revokeInvite(db, { workspaceId: await onlyWorkspaceId(db), id: second.record.id }, new Date(), {
        actorId: owner.id,
      }),
    ).toBeNull();
    await expect(
      updateUserAdmin(db, owner.id, { disabled: true }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("creates users with roles, disables and enables them, and ends sessions on disable", async () => {
    const { db, owner } = await setup();
    const blair = await addUser(db, owner, "blair", "member");
    expect(blair.role).toBe("member");
    const session = await createSession(db, blair.id, { now: new Date() });

    const disabled = await updateUserAdmin(
      db,
      blair.id,
      { disabled: true },
      { actorId: owner.id, now: new Date() },
    );
    expect(disabled.disabledAt).not.toBeNull();
    expect(await validateSession(db, session, new Date())).toBeNull();
    expect(await verifyLoginWithHash(db, "blair", "blair password", { cost: TEST_COST })).toBeNull();
    expect(
      await verifyLoginWithHash(db, "blair@example.com", "blair password", { cost: TEST_COST }),
    ).toBeNull();

    const enabled = await updateUserAdmin(db, blair.id, { disabled: false }, { actorId: owner.id });
    expect(enabled.disabledAt).toBeNull();
    expect(
      (await verifyLoginWithHash(db, "blair@example.com", "blair password", { cost: TEST_COST }))?.user,
    ).toMatchObject({ id: blair.id });

    const promoted = await updateUserAdmin(db, blair.id, { role: "admin" }, { actorId: owner.id });
    expect(promoted.role).toBe("admin");
    await expect(
      updateUserAdmin(db, blair.id, { disabled: true }, { actorId: blair.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const demoted = await updateUserAdmin(db, blair.id, { role: "member" }, { actorId: owner.id });
    await expect(
      updateUserAdmin(db, blair.id, { username: "root" }, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "conflict", message: "That username is already taken" });
    expect(demoted.role).toBe("member");
  });

  it("requires an enabled manager actor for admin writes", async () => {
    const { db, owner } = await setup();
    const workspaceId = await onlyWorkspaceId(db);
    const admin = await addUser(db, owner, "admin", "admin");
    const member = await addUser(db, owner, "member", "member");
    const link = await createInvite(db, { workspaceId, role: "member" }, new Date(), {
      actorId: admin.id,
    });
    const token = await createApiToken(db, { userId: member.id, workspaceId }, "key", new Date());
    await setBothRoles(db, admin.id, "member", { actorId: owner.id });

    for (const call of [
      () =>
        createUser(
          db,
          {
            username: "nope",
            email: "nope@example.com",
            password: "password123",
            role: "member",
            workspaceId,
          },
          { actorId: admin.id, cost: TEST_COST },
        ),
      () => updateUserAdmin(db, member.id, { username: "nope" }, { actorId: admin.id }),
      () => adminSetUserPassword(db, member.id, "new password", { actorId: admin.id, cost: TEST_COST }),
      () => createInvite(db, { workspaceId, role: "member" }, new Date(), { actorId: admin.id }),
      () => revokeInvite(db, { workspaceId, id: link.record.id }, new Date(), { actorId: admin.id }),
      () => revokeAnyApiToken(db, { actorId: admin.id, workspaceId, id: token.record.id }, new Date()),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "forbidden" });
    }

    await setBothRoles(db, admin.id, "admin", { actorId: owner.id });
    await updateUserAdmin(db, admin.id, { disabled: true }, { actorId: owner.id });
    await expect(
      createInvite(db, { workspaceId, role: "member" }, new Date(), { actorId: admin.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("creates the first owner and its session in one transaction", async () => {
    const db = await newDb();
    const now = new Date("2026-01-01T00:00:00.000Z");
    const created = await bootstrapUserWithSession(
      db,
      { username: "alex", email: "alex@example.com", password: "correct horse" },
      now,
      { cost: TEST_COST },
    );
    expect(created?.user).toMatchObject({ username: "alex", role: "owner" });
    expect(await validateSession(db, created?.sessionToken ?? "", now)).toMatchObject({
      id: created?.user.id,
    });
    expect(
      await bootstrapUserWithSession(
        db,
        { username: "other", email: "other@example.com", password: "correct horse" },
        now,
        { cost: TEST_COST },
      ),
    ).toBeNull();
  });

  it("hashes passwords before taking row locks", async () => {
    const { db, owner } = await setup();
    const target = await addUser(db, owner, "target", "member");
    const wrapped = db as unknown as { transaction: (...args: unknown[]) => unknown };
    const real = wrapped.transaction.bind(db);
    let entered = false;
    wrapped.transaction = (...args: unknown[]) => {
      entered = true;
      return (real as (...a: unknown[]) => unknown)(...args);
    };
    try {
      const creating = createUser(
        db,
        {
          username: "new",
          email: "new@example.com",
          password: "password123",
          role: "member",
          workspaceId: await onlyWorkspaceId(db),
        },
        { actorId: owner.id, cost: TEST_COST },
      );
      expect(entered).toBe(false);
      await creating;
      expect(entered).toBe(true);

      entered = false;
      const setting = adminSetUserPassword(db, target.id, "new target password", {
        actorId: owner.id,
        cost: TEST_COST,
      });
      expect(entered).toBe(false);
      await setting;
      expect(entered).toBe(true);
    } finally {
      wrapped.transaction = real;
    }
  });

  it("validates scrypt cost with one shared rule", () => {
    expect(resolveScryptCost(2 ** 10)).toBe(2 ** 10);
    expect(resolveScryptCost(2 ** 15)).toBe(2 ** 15);
    for (const bad of [0, 1023, 1000, 2 ** 21, 1.5, Number.NaN]) {
      expect(() => resolveScryptCost(bad)).toThrow(/power of two from 1024 to 1048576/);
    }
  });
  it("refuses to disable an owner even through the local CLI update path", async () => {
    const { db, owner } = await setup();
    await expect(
      updateUserAdmin(db, owner.id, { disabled: true }, { actorId: owner.id, local: true }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await getUser(db, owner.id))?.disabledAt).toBeNull();
  });

  it("checks the enabled account and verified password hash inside credential writes", async () => {
    const { db, owner } = await setup();
    const member = await addUser(db, owner, "member", "member");
    const verified = await verifyPasswordById(db, owner.id, "owner password", { cost: TEST_COST });
    expect(verified?.passwordHash).toBeTruthy();
    expect(await verifyPasswordById(db, owner.id, "wrong password", { cost: TEST_COST })).toBeNull();
    expect(await verifyPasswordById(db, "missing", "owner password", { cost: TEST_COST })).toBeNull();

    await expect(
      setUserCredentials(
        db,
        owner.id,
        { username: "renamed" },
        { expectedPasswordHash: verified?.passwordHash ?? "" },
      ),
    ).resolves.toMatchObject({ username: "renamed" });
    await expect(
      setUserCredentials(db, owner.id, { username: "wrong-hash" }, { expectedPasswordHash: "not-the-hash" }),
    ).rejects.toMatchObject({ code: "invalid_credentials" });
    expect((await getUser(db, owner.id))?.username).toBe("renamed");

    const memberVerified = await verifyPasswordById(db, member.id, "member password", {
      cost: TEST_COST,
    });
    await updateUserAdmin(db, member.id, { disabled: true }, { actorId: owner.id });
    expect(await verifyPasswordById(db, member.id, "member password", { cost: TEST_COST })).toBeNull();
    await expect(
      setUserCredentials(
        db,
        member.id,
        { username: "cannot-write" },
        { expectedPasswordHash: memberVerified?.passwordHash ?? "" },
      ),
    ).rejects.toMatchObject({ code: "invalid_credentials" });
    expect((await getUser(db, member.id))?.username).toBe("member");
  });

  it("writes account activity at most once a minute and keeps it after sessions are deleted", async () => {
    const { db, owner } = await setup();
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    const token = await createSession(db, owner.id, { now: t0 });
    const activityOf = async () => {
      const [row] = await db
        .select({ at: schema.users.lastActiveAt })
        .from(schema.users)
        .where(eq(schema.users.id, owner.id));
      return row?.at ?? null;
    };
    expect(await activityOf()).toBe(t0.toISOString());
    await validateSession(db, token, new Date(t0.getTime() + 30_000));
    expect(await activityOf()).toBe(t0.toISOString());
    const later = new Date(t0.getTime() + 61_000);
    await validateSession(db, token, later);
    expect(await activityOf()).toBe(later.toISOString());

    // An idle stream check (slide false) must not touch activity even after a minute.
    await validateSession(db, token, new Date(later.getTime() + 120_000), { slide: false });
    expect(await activityOf()).toBe(later.toISOString());

    await updateUserAdmin(db, owner.id, { disabled: true }, { actorId: owner.id }).catch(() => {});
    // Owners cannot be disabled, so use another account and prove the timestamp survives disable.
    const member = await addUser(db, owner, "member", "member");
    const memberToken = await createSession(db, member.id, { now: t0 });
    const [before] = await db
      .select({ at: schema.users.lastActiveAt })
      .from(schema.users)
      .where(eq(schema.users.id, member.id));
    expect(before?.at).toBe(t0.toISOString());
    await updateUserAdmin(db, member.id, { disabled: true }, { actorId: owner.id });
    expect(await validateSession(db, memberToken, t0)).toBeNull();
    const [after] = await db
      .select({ at: schema.users.lastActiveAt })
      .from(schema.users)
      .where(eq(schema.users.id, member.id));
    expect(after?.at).toBe(t0.toISOString());
  });

  it("sends activity UPDATEs only when the minute passed and skips a locked user row", async () => {
    const { db, owner } = await setup();
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    const session = await createSession(db, owner.id, { now: t0 });
    const { token } = await createApiToken(
      db,
      { userId: owner.id, workspaceId: await onlyWorkspaceId(db) },
      "agent",
      t0,
    );
    await db.execute(sql.raw("create table activity_writes (n int)"));
    await db.execute(
      sql.raw(
        "create function log_activity_write() returns trigger language plpgsql as $$ begin insert into activity_writes values (1); return null; end $$",
      ),
    );
    await db.execute(
      sql.raw(
        "create trigger log_activity_write after update on users for each statement execute function log_activity_write()",
      ),
    );
    const writes = async () => {
      const result = await db.execute<{ n: number }>(sql`select count(*)::int as n from activity_writes`);
      return Number(result.rows[0]?.n ?? 0);
    };

    expect(await writes()).toBe(0);
    await validateSession(db, session, new Date(t0.getTime() + 30_000));
    expect(await writes()).toBe(0);
    const sessionLater = new Date(t0.getTime() + 61_000);
    await validateSession(db, session, sessionLater);
    expect(await writes()).toBe(1);

    await verifyApiToken(db, token, new Date(sessionLater.getTime() + 30_000));
    expect(await writes()).toBe(1);
    await verifyApiToken(db, token, new Date(sessionLater.getTime() + 61_000));
    expect(await writes()).toBe(2);

    await validateSession(db, session, new Date(sessionLater.getTime() + 300_000), { slide: false });
    expect(await writes()).toBe(2);

    // A row locked by another write is skipped instead of making the request wait.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select id from users where id = ${owner.id} for no key update`);
      acquired();
      await gate;
    });
    await held;
    try {
      const blocked = await Promise.race([
        validateSession(db, session, new Date(sessionLater.getTime() + 600_000)),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1000)),
      ]);
      expect(blocked).toMatchObject({ id: owner.id });
      const [row] = await db
        .select({ at: schema.users.lastActiveAt })
        .from(schema.users)
        .where(eq(schema.users.id, owner.id));
      expect(row?.at).toBe(new Date(sessionLater.getTime() + 61_000).toISOString());
    } finally {
      release();
      await holder;
    }
  });

  it("locks users with FOR NO KEY UPDATE so foreign key checks do not wait", async () => {
    const { db, owner } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select id from users where id = ${owner.id} for key share`);
      acquired();
      await gate;
    });
    await held;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql.raw("set local lock_timeout = 300"));
        const locked = await lockUsers(tx as unknown as Db, [owner.id]);
        expect(locked.get(owner.id)?.username).toBe(owner.username);
      });
    } finally {
      release();
      await holder;
    }
  });
});
