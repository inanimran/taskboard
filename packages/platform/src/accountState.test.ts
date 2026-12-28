import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { afterEach, describe, expect, it } from "vitest";
import { type AccountInitOptions, configureAccountInit } from "./accountInit";
import { acceptUserLink, createUserLink } from "./links";
import { bootstrapUser, createUser } from "./users";

const TEST_COST = 2 ** 10;
const T0 = new Date("2026-01-02T03:04:05.000Z");

const opened: TestDb[] = [];

afterEach(async () => {
  configureAccountInit(null);
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

describe("account initialization seam", () => {
  it("calls the server hook for bootstrap, admin-created and invited accounts", async () => {
    const db = await newDb();
    const calls: Array<{ userId: string; now: Date; opts: AccountInitOptions }> = [];
    configureAccountInit(async (_db, userId, now, opts) => {
      calls.push({ userId, now, opts });
    });
    const owner = await bootstrapUser(
      db,
      {
        username: "owner",
        email: "owner@example.com",
        password: "correct horse",
        timezone: "Asia/Tokyo",
      },
      { cost: TEST_COST, now: T0 },
    );
    if (!owner) throw new Error("owner missing");
    expect(calls.at(-1)).toMatchObject({
      userId: owner.id,
      now: T0,
      opts: { timezone: "Asia/Tokyo", firstShared: true },
    });

    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: owner.id, cost: TEST_COST, now: T0 },
    );
    expect(calls.at(-1)).toMatchObject({
      userId: member.id,
      now: T0,
      opts: { timezone: null },
    });

    const link = await createUserLink(db, { kind: "invite", role: "member" }, T0, { actorId: owner.id });
    const invited = await acceptUserLink(
      db,
      link.token,
      {
        username: "invited",
        email: "invited@example.com",
        password: "invited password",
        timezone: "America/New_York",
      },
      T0,
      { cost: TEST_COST },
    );
    expect(calls.at(-1)).toMatchObject({
      userId: invited.user.id,
      now: T0,
      opts: { timezone: "America/New_York" },
    });
  });

  it("does not write workspace rows itself when no initializer is configured", async () => {
    const db = await newDb();
    const owner = await bootstrapUser(
      db,
      {
        username: "owner",
        email: "owner@example.com",
        password: "correct horse",
        timezone: "Asia/Tokyo",
      },
      { cost: TEST_COST, now: T0 },
    );
    if (!owner) throw new Error("owner missing");
    expect(await db.select().from(schema.userSettings)).toEqual([]);
    expect(await db.select().from(schema.userWorkspaceState)).toEqual([]);
    expect(await db.select().from(schema.settings)).toEqual([]);
  });

  it("rejects an unknown time zone before creating the account", async () => {
    const db = await newDb();
    const calls: string[] = [];
    configureAccountInit(async (_db, userId) => {
      calls.push(userId);
    });
    await expect(
      bootstrapUser(
        db,
        {
          username: "owner",
          email: "owner@example.com",
          password: "correct horse",
          timezone: "Mars/Olympus_Mons",
        },
        { cost: TEST_COST },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toEqual([]);
    expect(await db.select().from(schema.users)).toEqual([]);
  });
});
