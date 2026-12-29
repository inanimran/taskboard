import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, ensureTestWorkspace, TEST_WORKSPACE, type TestDb } from "@taskboard/database/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { initializeAccount, requestScopeSql, setFirstSetupSharedTimezone } from "./accountState";

const workspaceId = TEST_WORKSPACE.id;
const T0 = new Date("2026-01-02T03:04:05.000Z");
const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  await ensureTestWorkspace(testDb.db);
  return testDb.db;
}

async function addUser(db: Db, id: string) {
  await db.insert(schema.users).values({
    id,
    username: id,
    email: `${id}@example.com`,
    passwordHash: "unused",
  });
  await db.insert(schema.workspaceMembers).values({ workspaceId: workspaceId, userId: id });
}

async function stateOf(db: Db, userId: string) {
  const [settings] = await db
    .select()
    .from(schema.userSettings)
    .where(eq(schema.userSettings.userId, userId));
  const [state] = await db
    .select()
    .from(schema.workspaceMembers)
    .where(eq(schema.workspaceMembers.userId, userId));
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
    await db.update(schema.workspaces).set({ timezone: "Europe/Berlin" });
    await db.insert(schema.taskActivity).values({
      workspaceId,
      id: "old-activity",
      action: "task.updated",
      actor: "token:old",
      at: "2026-01-01T00:00:00.000Z",
    });
    await initializeAccount(db, { userId: "owner", workspaceId }, T0);
    expect(await stateOf(db, "owner")).toMatchObject({
      settings: { timezone: "Europe/Berlin", timeFormat: "auto" },
      state: { agentSeenAt: T0.toISOString(), agentSeenSeq: 1 },
    });

    await addUser(db, "other");
    await initializeAccount(db, { userId: "other", workspaceId }, T0, { timezone: "Asia/Tokyo" });
    expect(await stateOf(db, "other")).toMatchObject({
      settings: { timezone: "Asia/Tokyo", timeFormat: "auto" },
      state: { agentSeenAt: T0.toISOString(), agentSeenSeq: 1 },
    });

    await db.insert(schema.users).values({
      id: "outside",
      username: "outside",
      email: "outside@example.com",
      passwordHash: "unused",
    });
    await expect(initializeAccount(db, { userId: "outside", workspaceId }, T0)).rejects.toMatchObject({
      code: "not_found",
    });

    await addUser(db, "bad");
    await expect(
      initializeAccount(db, { userId: "bad", workspaceId }, T0, { timezone: "Mars/Olympus_Mons" }),
    ).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("sets the shared zone on first setup only when TZ is unset", async () => {
    const db = await newDb();
    await withEnvTz(undefined, () => setFirstSetupSharedTimezone(db, workspaceId, "Asia/Tokyo", T0));
    expect(await db.select().from(schema.workspaces)).toMatchObject([{ timezone: "Asia/Tokyo" }]);

    const db2 = await newDb();
    await withEnvTz("Europe/London", () => setFirstSetupSharedTimezone(db2, workspaceId, "Asia/Tokyo", T0));
    expect(await db2.select().from(schema.workspaces)).toMatchObject([{ timezone: null }]);
  });

  it("finds one workspace by address or id, and the one with that id when an address looks like it", async () => {
    const db = await newDb();
    const [first, second] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    // Services refuse such an address; this is what happens should one exist all the same.
    await db.insert(schema.workspaces).values([
      { id: first, slug: "first", name: "First" },
      { id: second, slug: first, name: "Second" },
    ]);
    await db
      .insert(schema.users)
      .values({ id: "kim", username: "kim", email: "kim@example.com", passwordHash: "x" });
    await db.insert(schema.workspaceMembers).values([
      { workspaceId: second, userId: "kim" },
      { workspaceId: first, userId: "kim" },
    ]);
    const find = async (ref: string | null, key?: string) => {
      const { workspace } = requestScopeSql(ref)(sql`${"kim"}`, key ? sql`${key}` : undefined);
      const { rows } = await db.execute<{ found: { id: string } | null }>(sql`select ${workspace} as found`);
      return rows.map((row) => row.found?.id);
    };
    expect(await find(first)).toEqual([first]);
    expect(await find("FIRST")).toEqual([first]);
    expect(await find(second)).toEqual([second]);
    expect(await find("nowhere")).toEqual([undefined]);
    expect(await find(first, second)).toEqual([second]);
    expect(await find(second, first)).toEqual([undefined]);
    expect(await find(null, second)).toEqual([second]);
  });
});
