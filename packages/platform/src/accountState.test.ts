import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { acceptUserLink, createUserLink } from "./links";
import { bootstrapUser, createUser } from "./users";

const TEST_COST = 2 ** 10;
const T0 = new Date("2026-01-02T03:04:05.000Z");

const opened: TestDb[] = [];
afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

async function withEnvTz<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const old = process.env.TZ;
  if (value === undefined) delete process.env.TZ;
  else process.env.TZ = value;
  try {
    return await fn();
  } finally {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  }
}

async function personalOf(db: Db, userId: string) {
  const [settings] = await db
    .select()
    .from(schema.userSettings)
    .where(eq(schema.userSettings.userId, userId));
  const [state] = await db
    .select()
    .from(schema.userWorkspaceState)
    .where(eq(schema.userWorkspaceState.userId, userId));
  return { settings, state };
}

describe("new account state", () => {
  it("uses the browser zone for the first setup and the shared zone too when TZ is unset", async () => {
    const db = await newDb();
    await db.insert(schema.taskActivity).values({
      id: "old-activity",
      action: "task.updated",
      actor: "token:old",
      at: "2026-01-01T00:00:00.000Z",
    });
    const user = await withEnvTz(undefined, () =>
      bootstrapUser(
        db,
        {
          username: "owner",
          email: "owner@example.com",
          password: "correct horse",
          timezone: "Asia/Tokyo",
        },
        { cost: TEST_COST, now: T0 },
      ),
    );
    if (!user) throw new Error("owner missing");
    const { settings, state } = await personalOf(db, user.id);
    expect(settings).toMatchObject({ timezone: "Asia/Tokyo", timeFormat: "auto" });
    expect(state).toMatchObject({ agentSeenAt: T0.toISOString(), agentSeenSeq: 1 });
    const shared = await db.select().from(schema.settings).where(eq(schema.settings.key, "timezone"));
    expect(shared).toHaveLength(1);
    expect(JSON.parse(shared[0]?.value ?? "null")).toBe("Asia/Tokyo");
  });

  it("does not replace the shared zone on setup when TZ is set", async () => {
    const db = await newDb();
    const user = await withEnvTz("Europe/London", () =>
      bootstrapUser(
        db,
        {
          username: "owner",
          email: "owner@example.com",
          password: "correct horse",
          timezone: "Asia/Tokyo",
        },
        { cost: TEST_COST, now: T0 },
      ),
    );
    if (!user) throw new Error("owner missing");
    expect((await personalOf(db, user.id)).settings?.timezone).toBe("Asia/Tokyo");
    const shared = await db.select().from(schema.settings).where(eq(schema.settings.key, "timezone"));
    expect(shared).toEqual([]);
  });

  it("starts accounts made by an admin with the shared zone and the current seen position", async () => {
    const db = await newDb();
    const owner = await bootstrapUser(
      db,
      { username: "owner", email: "owner@example.com", password: "owner password" },
      { cost: TEST_COST, now: T0 },
    );
    if (!owner) throw new Error("owner missing");
    await db.insert(schema.settings).values({
      key: "timezone",
      value: JSON.stringify("Europe/Berlin"),
      updatedAt: T0.toISOString(),
    });
    await db.insert(schema.taskActivity).values({
      id: "old-activity",
      action: "task.updated",
      actor: "token:old",
      at: "2026-01-03T00:00:00.000Z",
    });
    const member = await createUser(
      db,
      { username: "member", email: "member@example.com", password: "member password", role: "member" },
      { actorId: owner.id, cost: TEST_COST, now: T0 },
    );
    const { settings, state } = await personalOf(db, member.id);
    expect(settings?.timezone).toBe("Europe/Berlin");
    expect(state?.agentSeenAt).toBe(T0.toISOString());
    expect(state?.agentSeenSeq).toBe(1);
  });

  it("uses the browser zone when accepting an invite, else the shared zone", async () => {
    const db = await newDb();
    const owner = await bootstrapUser(
      db,
      { username: "owner", email: "owner@example.com", password: "owner password" },
      { cost: TEST_COST, now: T0 },
    );
    if (!owner) throw new Error("owner missing");
    await db
      .insert(schema.settings)
      .values({
        key: "timezone",
        value: JSON.stringify("Europe/Berlin"),
        updatedAt: T0.toISOString(),
      })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value: JSON.stringify("Europe/Berlin") },
      });
    const withZone = await createUserLink(db, { kind: "invite", role: "member" }, T0, { actorId: owner.id });
    const acceptedZone = await acceptUserLink(
      db,
      withZone.token,
      {
        username: "newbie",
        email: "newbie@example.com",
        password: "newbie password",
        timezone: "America/New_York",
      },
      T0,
      { cost: TEST_COST },
    );
    expect((await personalOf(db, acceptedZone.user.id)).settings?.timezone).toBe("America/New_York");

    const withoutZone = await createUserLink(db, { kind: "invite", role: "member" }, T0, {
      actorId: owner.id,
    });
    const acceptedShared = await acceptUserLink(
      db,
      withoutZone.token,
      { username: "shared", email: "shared@example.com", password: "shared password" },
      T0,
      { cost: TEST_COST },
    );
    expect((await personalOf(db, acceptedShared.user.id)).settings?.timezone).toBe("Europe/Berlin");
  });

  it("rejects an unknown time zone", async () => {
    const db = await newDb();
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
  });
});
