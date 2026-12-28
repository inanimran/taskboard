import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { initializeAccount, setFirstSetupSharedTimezone } from "./accountState";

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

async function addUser(db: Db, id: string) {
  await db.insert(schema.users).values({
    id,
    username: id,
    email: `${id}@example.com`,
    passwordHash: "unused",
  });
}

async function stateOf(db: Db, userId: string) {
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

describe("account state", () => {
  it("gives a new account the chosen or shared zone and the current activity position", async () => {
    const db = await newDb();
    await addUser(db, "owner");
    await db.insert(schema.settings).values({
      key: "timezone",
      value: JSON.stringify("Europe/Berlin"),
      updatedAt: T0.toISOString(),
    });
    await db.insert(schema.taskActivity).values({
      id: "old-activity",
      action: "task.updated",
      actor: "token:old",
      at: "2026-01-01T00:00:00.000Z",
    });
    await initializeAccount(db, "owner", T0);
    expect(await stateOf(db, "owner")).toMatchObject({
      settings: { timezone: "Europe/Berlin", timeFormat: "auto" },
      state: { agentSeenAt: T0.toISOString(), agentSeenSeq: 1 },
    });

    await addUser(db, "other");
    await initializeAccount(db, "other", T0, { timezone: "Asia/Tokyo" });
    expect(await stateOf(db, "other")).toMatchObject({
      settings: { timezone: "Asia/Tokyo", timeFormat: "auto" },
      state: { agentSeenAt: T0.toISOString(), agentSeenSeq: 1 },
    });

    await addUser(db, "bad");
    await expect(initializeAccount(db, "bad", T0, { timezone: "Mars/Olympus_Mons" })).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("sets the shared zone on first setup only when TZ is unset", async () => {
    const db = await newDb();
    await withEnvTz(undefined, () => setFirstSetupSharedTimezone(db, "Asia/Tokyo", T0));
    const shared = await db.select().from(schema.settings).where(eq(schema.settings.key, "timezone"));
    expect(JSON.parse(shared[0]?.value ?? "null")).toBe("Asia/Tokyo");

    const db2 = await newDb();
    await withEnvTz("Europe/London", () => setFirstSetupSharedTimezone(db2, "Asia/Tokyo", T0));
    expect(await db2.select().from(schema.settings).where(eq(schema.settings.key, "timezone"))).toEqual([]);
  });
});
