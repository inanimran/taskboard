import { createHash } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  acceptUserLink,
  createUserLink,
  inspectUserLink,
  listOpenUserLinks,
  purgeOldUserLinks,
  revokeUserLink,
} from "./links";
import { createSession, validateSession } from "./sessions";
import {
  bootstrapUser,
  createUser,
  setUserCredentials,
  type User,
  updateUserAdmin,
  verifyLoginWithHash,
} from "./users";

const TEST_COST = 2 ** 10;
const T0 = new Date("2026-01-01T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

async function setup(): Promise<{ db: Db; admin: User }> {
  const db = await newDb();
  const admin = await bootstrapUser(
    db,
    { username: "root", email: "root@example.com", password: "admin password" },
    { cost: TEST_COST },
  );
  if (!admin) throw new Error("admin was not created");
  return { db, admin };
}

async function linkErrorOf(fn: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await fn();
  } catch (err) {
    return err as Record<string, unknown>;
  }
  throw new Error("expected the link to fail");
}

function disableOnTransaction(db: Db, userId: string, at: Date): Db {
  let disabled = false;
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return async (fn: (tx: unknown) => unknown, opts?: unknown) => {
          if (!disabled) {
            disabled = true;
            await target
              .update(schema.users)
              .set({ disabledAt: at.toISOString() })
              .where(eq(schema.users.id, userId));
          }
          return await (target.transaction as (...args: unknown[]) => unknown)(fn, opts);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("user links", () => {
  it("stores only the hash, expires after seven days, lists open links and revokes them", async () => {
    const { db, admin } = await setup();
    const actor = { actorId: admin.id };
    const { token, record } = await createUserLink(db, { kind: "invite", role: "member" }, T0, actor);
    expect(record).toMatchObject({
      kind: "invite",
      role: "member",
      userId: null,
      createdByUserId: admin.id,
      usedAt: null,
      revokedAt: null,
      expiresAt: new Date(T0.getTime() + 7 * DAY_MS).toISOString(),
    });
    expect(record).not.toHaveProperty("tokenHash");
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    const stored = (await db.select().from(schema.userLinks))[0];
    if (!stored) throw new Error("link row missing");
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(stored)).not.toContain(token);

    expect(await inspectUserLink(db, token, T0)).toEqual({ kind: "invite" });
    const open = await listOpenUserLinks(db, admin.id, T0);
    expect(open.map((item) => item.id)).toEqual([record.id]);
    expect(open[0]).not.toHaveProperty("tokenHash");
    expect(await listOpenUserLinks(db, admin.id, new Date(T0.getTime() + 8 * DAY_MS))).toEqual([]);

    const revokedAt = new Date(T0.getTime() + 60_000);
    expect(await revokeUserLink(db, record.id, revokedAt, actor)).toMatchObject({ id: record.id });
    expect(await revokeUserLink(db, record.id, revokedAt, actor)).toBeNull();
    expect(await listOpenUserLinks(db, admin.id, T0)).toEqual([]);
    expect((await db.select().from(schema.userLinks))[0]?.revokedAt).toBe(revokedAt.toISOString());
  });

  it("gives the same error for unknown, expired, revoked and used links", async () => {
    const { db, admin } = await setup();
    const actor = { actorId: admin.id };
    const { token: expired } = await createUserLink(db, { kind: "invite", role: "member" }, T0, actor);
    const { token: revoked, record: revokedRecord } = await createUserLink(
      db,
      { kind: "invite", role: "member" },
      T0,
      actor,
    );
    await revokeUserLink(db, revokedRecord.id, T0, actor);
    const { token: used } = await createUserLink(db, { kind: "invite", role: "member" }, T0, actor);
    await acceptUserLink(
      db,
      used,
      { username: "blair", email: "blair@example.com", password: "correct horse" },
      T0,
      { cost: TEST_COST },
    );
    const day8 = new Date(T0.getTime() + 8 * DAY_MS);
    const errors = [
      await linkErrorOf(() => inspectUserLink(db, "unknown-token", T0)),
      await linkErrorOf(() => inspectUserLink(db, expired, day8)),
      await linkErrorOf(() => inspectUserLink(db, revoked, T0)),
      await linkErrorOf(() => inspectUserLink(db, used, T0)),
    ];
    for (const error of errors) {
      expect(error).toMatchObject({
        code: "invalid",
        message: "That link is invalid or has expired",
      });
    }
    expect(new Set(errors.map((error) => `${error.name}:${error.message}`)).size).toBe(1);
  });

  it("accepts one link eight times at once with different usernames as one account", async () => {
    const { db, admin } = await setup();
    const { token, record } = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: admin.id,
    });
    const names = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    const results = await Promise.allSettled(
      names.map((username, index) =>
        acceptUserLink(
          db,
          token,
          {
            username,
            email: `${username}${index}@example.com`,
            password: "correct horse",
          },
          T0,
          { cost: TEST_COST },
        ),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(7);
    for (const result of rejected) {
      expect((result as PromiseRejectedResult).reason).toMatchObject({ code: "invalid" });
    }
    const accounts = await db.select().from(schema.users);
    expect(accounts).toHaveLength(2);
    const row = (await db.select().from(schema.userLinks)).find((item) => item.id === record.id);
    expect(row?.usedAt).toBe(T0.toISOString());
    const created = accounts.find((account) => account.id !== admin.id);
    expect(names).toContain(created?.username);
    expect(created?.role).toBe("member");
    expect(
      await verifyLoginWithHash(db, created?.email ?? "", "correct horse", { cost: TEST_COST }),
    ).not.toBeNull();
  });

  it("leaves the link usable when a name or email is taken", async () => {
    const { db, admin } = await setup();
    const actor = { actorId: admin.id };
    const { token } = await createUserLink(db, { kind: "invite", role: "member" }, T0, actor);
    await expect(
      acceptUserLink(
        db,
        token,
        { username: "root", email: "new@example.com", password: "correct horse" },
        T0,
        { cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "conflict", message: "That username is already taken" });
    expect(await inspectUserLink(db, token, T0)).toEqual({ kind: "invite" });
    await expect(
      acceptUserLink(
        db,
        token,
        { username: "newuser", email: "ROOT@example.com", password: "correct horse" },
        T0,
        { cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "conflict", message: "That email is already taken" });
    expect(await inspectUserLink(db, token, T0)).toEqual({ kind: "invite" });
    const accepted = await acceptUserLink(
      db,
      token,
      { username: "newuser", email: "new@example.com", password: "correct horse" },
      T0,
      { cost: TEST_COST },
    );
    expect(accepted.user).toMatchObject({
      username: "newuser",
      email: "new@example.com",
      role: "member",
    });
    expect(await validateSession(db, accepted.sessionToken, T0)).toMatchObject({
      id: accepted.user.id,
    });
  });

  it("accepts a reset once, sets the password, ends sessions and revokes other reset links", async () => {
    const { db, admin } = await setup();
    const actor = { actorId: admin.id };
    const blair = await createUser(
      db,
      { username: "blair", email: "blair@example.com", password: "old password", role: "member" },
      { ...actor, cost: TEST_COST },
    );
    const sessionA = await createSession(db, blair.id, { now: T0 });
    const sessionB = await createSession(db, blair.id, { now: T0 });
    const first = await createUserLink(db, { kind: "reset", userId: blair.id }, T0, actor);
    const second = await createUserLink(db, { kind: "reset", userId: blair.id }, T0, actor);
    expect(await inspectUserLink(db, first.token, T0)).toEqual({
      kind: "reset",
      username: "blair",
    });

    const accepted = await acceptUserLink(
      db,
      first.token,
      { password: "new password" },
      new Date(T0.getTime() + 1_000),
      { cost: TEST_COST },
    );
    expect(accepted.kind).toBe("reset");
    expect(accepted.user.username).toBe("blair");
    expect(await validateSession(db, sessionA, T0)).toBeNull();
    expect(await validateSession(db, sessionB, T0)).toBeNull();
    expect(await validateSession(db, accepted.sessionToken, new Date(T0.getTime() + 1_000))).toMatchObject({
      id: blair.id,
    });
    expect(await verifyLoginWithHash(db, "blair", "old password", { cost: TEST_COST })).toBeNull();
    expect(
      await verifyLoginWithHash(db, "blair@example.com", "new password", { cost: TEST_COST }),
    ).not.toBeNull();
    await expect(inspectUserLink(db, first.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(inspectUserLink(db, second.token, T0)).rejects.toMatchObject({ code: "invalid" });

    const third = await createUserLink(db, { kind: "reset", userId: blair.id }, T0, actor);
    await setUserCredentials(db, blair.id, { password: "third password" }, { cost: TEST_COST });
    await expect(inspectUserLink(db, third.token, T0)).rejects.toMatchObject({ code: "invalid" });
  });

  it("requires the creator to still be allowed to make the invite, even if not revoked", async () => {
    const { db, admin } = await setup();
    const blair = await createUser(
      db,
      { username: "blair", email: "blair@example.com", password: "blair password", role: "admin" },
      { actorId: admin.id, cost: TEST_COST },
    );
    const madeByBlair = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: blair.id,
    });
    const resetForMember = await createUser(
      db,
      { username: "casey", email: "casey@example.com", password: "casey password", role: "member" },
      { actorId: admin.id, cost: TEST_COST },
    ).then(
      async (casey) =>
        await createUserLink(db, { kind: "reset", userId: casey.id }, T0, { actorId: blair.id }),
    );
    await updateUserAdmin(db, blair.id, { role: "member" }, { actorId: admin.id, now: T0 });
    await expect(inspectUserLink(db, madeByBlair.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(inspectUserLink(db, resetForMember.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await db
      .update(schema.userLinks)
      .set({ revokedAt: null })
      .where(eq(schema.userLinks.id, madeByBlair.record.id));
    await expect(
      acceptUserLink(
        db,
        madeByBlair.token,
        { username: "newbie", email: "newbie@example.com", password: "correct horse" },
        T0,
        { cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(await db.select().from(schema.users)).toHaveLength(3);
  });

  it("stops reset links for disabled accounts and revokes links made by a disabled admin", async () => {
    const { db, admin } = await setup();
    const blair = await createUser(
      db,
      { username: "blair", email: "blair@example.com", password: "blair password", role: "admin" },
      { actorId: admin.id, cost: TEST_COST },
    );
    const adminActor = { actorId: admin.id };
    const blairActor = { actorId: blair.id };
    const disabledByBlair = await createUserLink(db, { kind: "invite", role: "member" }, T0, blairActor);
    const resetForBlair = await createUserLink(db, { kind: "reset", userId: blair.id }, T0, adminActor);
    const blairSession = await createSession(db, blair.id, { now: T0 });
    await updateUserAdmin(db, blair.id, { disabled: true }, { actorId: admin.id, now: T0 });
    await expect(inspectUserLink(db, disabledByBlair.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(inspectUserLink(db, resetForBlair.token, T0)).rejects.toMatchObject({ code: "invalid" });
    expect(await validateSession(db, blairSession, T0)).toBeNull();
    await expect(
      createUserLink(db, { kind: "reset", userId: blair.id }, T0, adminActor),
    ).rejects.toMatchObject({ code: "conflict", message: "That account is disabled" });
  });

  it("lets owners make and see all links, and admins only member invites and resets", async () => {
    const { db, admin: owner } = await setup();
    const admin = await createUser(
      db,
      { username: "admin", email: "admin@example.com", password: "admin password", role: "admin" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const otherAdmin = await createUser(
      db,
      { username: "other", email: "other@example.com", password: "other password", role: "admin" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: owner.id, cost: TEST_COST },
    );

    await expect(
      createUserLink(db, { kind: "invite", role: "admin" }, T0, { actorId: admin.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "Only the owner can do that" });
    await expect(
      createUserLink(db, { kind: "reset", userId: otherAdmin.id }, T0, { actorId: admin.id }),
    ).rejects.toMatchObject({ code: "forbidden", message: "Only the owner can do that" });
    await expect(
      createUserLink(db, { kind: "reset", userId: owner.id }, T0, { actorId: owner.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      createUserLink(db, { kind: "invite", role: "member" }, T0, { actorId: member.id }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const adminInvite = await createUserLink(db, { kind: "invite", role: "admin" }, T0, {
      actorId: owner.id,
    });
    const adminReset = await createUserLink(db, { kind: "reset", userId: otherAdmin.id }, T0, {
      actorId: owner.id,
    });
    const memberInviteByAdmin = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: admin.id,
    });
    const memberResetByAdmin = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: admin.id,
    });

    const ownerList = await listOpenUserLinks(db, owner.id, T0);
    expect(ownerList.map((item) => item.id).sort()).toEqual(
      [
        adminInvite.record.id,
        adminReset.record.id,
        memberInviteByAdmin.record.id,
        memberResetByAdmin.record.id,
      ].sort(),
    );
    const adminList = await listOpenUserLinks(db, admin.id, T0);
    expect(adminList.map((item) => item.id).sort()).toEqual(
      [memberInviteByAdmin.record.id, memberResetByAdmin.record.id].sort(),
    );
    await expect(listOpenUserLinks(db, member.id, T0)).rejects.toMatchObject({ code: "forbidden" });
    await expect(revokeUserLink(db, adminInvite.record.id, T0, { actorId: admin.id })).rejects.toMatchObject({
      code: "forbidden",
      message: "Only the owner can do that",
    });
    await expect(
      revokeUserLink(db, memberInviteByAdmin.record.id, T0, { actorId: admin.id }),
    ).resolves.toMatchObject({ id: memberInviteByAdmin.record.id });
    await expect(revokeUserLink(db, adminReset.record.id, T0, { actorId: owner.id })).resolves.toMatchObject({
      id: adminReset.record.id,
    });
  });

  it("invalidates a reset link when its target is later promoted above the creator", async () => {
    const { db, admin: owner } = await setup();
    const admin = await createUser(
      db,
      { username: "admin", email: "admin@example.com", password: "admin password", role: "admin" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const reset = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: admin.id,
    });
    await updateUserAdmin(db, member.id, { role: "admin" }, { actorId: owner.id });
    await expect(inspectUserLink(db, reset.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(
      acceptUserLink(db, reset.token, { password: "new member password" }, T0, { cost: TEST_COST }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("purges links expired, used or revoked more than thirty days ago", async () => {
    const { db, admin } = await setup();
    const actor = { actorId: admin.id };
    const old = new Date(T0.getTime() - 40 * DAY_MS);
    const expired = await createUserLink(db, { kind: "invite", role: "member" }, old, actor);
    const used = await createUserLink(db, { kind: "invite", role: "member" }, old, actor);
    await db
      .update(schema.userLinks)
      .set({ usedAt: new Date(old.getTime() + DAY_MS).toISOString() })
      .where(eq(schema.userLinks.id, used.record.id));
    const revoked = await createUserLink(db, { kind: "invite", role: "member" }, old, actor);
    await db
      .update(schema.userLinks)
      .set({ revokedAt: new Date(old.getTime() + DAY_MS).toISOString() })
      .where(eq(schema.userLinks.id, revoked.record.id));
    const recent = await createUserLink(db, { kind: "invite", role: "member" }, T0, actor);

    expect(await purgeOldUserLinks(db, new Date(T0.getTime() + 20 * DAY_MS))).toBe(3);
    const remaining = await db.select({ id: schema.userLinks.id }).from(schema.userLinks);
    expect(remaining.map((row) => row.id)).toEqual([recent.record.id]);
    expect(expired.token).toBeTruthy();
  });

  it("never creates a usable reset link while disabling over 30 rounds", async () => {
    const { db, admin } = await setup();
    const blair = await createUser(
      db,
      { username: "blair", email: "blair@example.com", password: "blair password", role: "member" },
      { actorId: admin.id, cost: TEST_COST },
    );
    for (let round = 0; round < 30; round++) {
      await updateUserAdmin(db, blair.id, { disabled: false }, { actorId: admin.id, now: T0 });
      const [made, disabled] = await Promise.allSettled([
        createUserLink(db, { kind: "reset", userId: blair.id }, T0, { actorId: admin.id }),
        updateUserAdmin(db, blair.id, { disabled: true }, { actorId: admin.id, now: T0 }),
      ]);
      expect(disabled.status, `disable ${round}`).toBe("fulfilled");
      if (made.status === "fulfilled") {
        await expect(inspectUserLink(db, made.value.token, T0)).rejects.toMatchObject({
          code: "invalid",
        });
      } else {
        expect(made.reason).toMatchObject({ code: "conflict" });
      }
    }
  }, 30_000);
  it("checks creator and target are enabled directly at inspect and accept before touching the form", async () => {
    const { db, admin } = await setup();
    const adminUser = await createUser(
      db,
      { username: "admin", email: "admin@example.com", password: "admin password", role: "admin" },
      { actorId: admin.id, cost: TEST_COST },
    );
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: admin.id, cost: TEST_COST },
    );
    const invite = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: adminUser.id,
    });
    const reset = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: adminUser.id,
    });

    // Bypass the automatic revocation to prove inspect and accept check the creator themselves.
    await db
      .update(schema.users)
      .set({ disabledAt: T0.toISOString() })
      .where(eq(schema.users.id, adminUser.id));
    for (const token of [invite.token, reset.token]) {
      await expect(inspectUserLink(db, token, T0)).rejects.toMatchObject({
        code: "invalid",
        message: "That link is invalid or has expired",
      });
      await expect(
        acceptUserLink(db, token, { username: "bad name", email: "bad", password: "x" }, T0, {
          cost: TEST_COST,
        }),
      ).rejects.toMatchObject({ code: "invalid", message: "That link is invalid or has expired" });
    }

    // A disabled target on a reset link is checked too, directly in the row.
    await db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, adminUser.id));
    const resetTarget = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: adminUser.id,
    });
    await db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(eq(schema.users.id, member.id));
    await expect(inspectUserLink(db, resetTarget.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(
      acceptUserLink(db, resetTarget.token, { password: "correct horse" }, T0, { cost: TEST_COST }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("revokes reset links on every role change and does not revive them after promote and demote", async () => {
    const { db, admin: owner } = await setup();
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const promotedLink = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: owner.id,
    });
    await updateUserAdmin(db, member.id, { role: "admin" }, { actorId: owner.id, now: T0 });
    await expect(inspectUserLink(db, promotedLink.token, T0)).rejects.toMatchObject({ code: "invalid" });
    const [row] = await db
      .select()
      .from(schema.userLinks)
      .where(eq(schema.userLinks.id, promotedLink.record.id));
    expect(row?.revokedAt).not.toBeNull();
    await updateUserAdmin(db, member.id, { role: "member" }, { actorId: owner.id, now: T0 });
    await expect(inspectUserLink(db, promotedLink.token, T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(
      acceptUserLink(db, promotedLink.token, { password: "new password" }, T0, { cost: TEST_COST }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("lists only links that would still work now", async () => {
    const { db, admin: owner } = await setup();
    const admin = await createUser(
      db,
      { username: "admin", email: "admin@example.com", password: "admin password", role: "admin" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: owner.id, cost: TEST_COST },
    );
    const byDemotedAdmin = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: admin.id,
    });
    const resetByAdmin = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: admin.id,
    });
    expect((await listOpenUserLinks(db, owner.id, T0)).map((item) => item.id).sort()).toEqual(
      [byDemotedAdmin.record.id, resetByAdmin.record.id].sort(),
    );
    await db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(eq(schema.users.id, admin.id));
    expect(await listOpenUserLinks(db, owner.id, T0)).toEqual([]);

    await db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, admin.id));
    const resetForMember = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: owner.id,
    });
    expect((await listOpenUserLinks(db, owner.id, T0)).map((item) => item.id)).toContain(
      resetForMember.record.id,
    );
    await db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(eq(schema.users.id, member.id));
    expect((await listOpenUserLinks(db, owner.id, T0)).map((item) => item.id)).not.toContain(
      resetForMember.record.id,
    );
  });
  it("rechecks the creator is enabled inside accept for both invite and reset links", async () => {
    const { db, admin } = await setup();
    const adminUser = await createUser(
      db,
      { username: "admin", email: "admin@example.com", password: "admin password", role: "admin" },
      { actorId: admin.id, cost: TEST_COST },
    );
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: admin.id, cost: TEST_COST },
    );
    const invite = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: adminUser.id,
    });
    await expect(
      acceptUserLink(
        disableOnTransaction(db, adminUser.id, T0),
        invite.token,
        { username: "newbie", email: "newbie@example.com", password: "correct horse" },
        T0,
        { cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "invalid" });

    await db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, adminUser.id));
    const [memberBefore] = await db.select().from(schema.users).where(eq(schema.users.id, member.id));
    const reset = await createUserLink(db, { kind: "reset", userId: member.id }, T0, {
      actorId: adminUser.id,
    });
    await expect(
      acceptUserLink(
        disableOnTransaction(db, adminUser.id, T0),
        reset.token,
        { password: "new password" },
        T0,
        { cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, member.id));
    expect(row?.passwordHash).toBe(memberBefore?.passwordHash);
  });
});
