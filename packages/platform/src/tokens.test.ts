import { createHash } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, ensureTestWorkspace, TEST_WORKSPACE, type TestDb } from "@taskboard/database/testing";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createApiToken, isApiTokenActive, listApiTokens, revokeAnyApiToken, verifyApiToken } from "./tokens";

const workspaceId = TEST_WORKSPACE.id;
const T0 = new Date("2026-01-01T00:00:00.000Z");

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

async function storedToken(db: Db, id?: string) {
  const rows = await db.select().from(schema.apiTokens);
  const row = id ? rows.find((item) => item.id === id) : rows[0];
  if (!row) throw new Error("token row missing");
  return row;
}

async function addUser(db: Db, id: string, username: string) {
  await db
    .insert(schema.users)
    .values({ id, username, email: `${username}@example.com`, passwordHash: "unused" });
  await db.insert(schema.workspaceMembers).values({ workspaceId, userId: id });
}

describe("API tokens", () => {
  it("stores only the hash and prefix, verifies by token, and throttles lastUsedAt", async () => {
    const db = await newDb();
    await addUser(db, "u1", "alex");
    const { token, record } = await createApiToken(db, { userId: "u1", workspaceId }, "laptop agent", T0);

    expect(token.startsWith("tb_")).toBe(true);
    expect(record.userId).toBe("u1");
    expect(record.prefix).toBe(token.slice(3, 11));
    expect(record).not.toHaveProperty("tokenHash");

    const stored = await storedToken(db);
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored.tokenHash).not.toBe(token);
    expect(JSON.stringify(stored)).not.toContain(token);

    const listed = await listApiTokens(db, { userId: "u1", workspaceId });
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("tokenHash");

    expect(await verifyApiToken(db, "tb_not-a-real-token", T0)).toBeNull();

    const firstUse = new Date(T0.getTime() + 5_000);
    expect(await verifyApiToken(db, token, firstUse)).toMatchObject({ id: record.id, userId: "u1" });
    expect((await storedToken(db)).lastUsedAt).toBe(firstUse.toISOString());

    await verifyApiToken(db, token, new Date(firstUse.getTime() + 30_000));
    expect((await storedToken(db)).lastUsedAt).toBe(firstUse.toISOString());

    const aMinuteLater = new Date(firstUse.getTime() + 60_000);
    await verifyApiToken(db, token, aMinuteLater);
    expect((await storedToken(db)).lastUsedAt).toBe(aMinuteLater.toISOString());
  });

  it("rejects revoked tokens and keeps the first revocation timestamp", async () => {
    const db = await newDb();
    await addUser(db, "u1", "alex");
    const { token, record } = await createApiToken(db, { userId: "u1", workspaceId }, "agent", T0);

    expect(await revokeAnyApiToken(db, { actorId: "u1", workspaceId, id: record.id }, T0)).toMatchObject({
      revoked: true,
    });
    expect(await verifyApiToken(db, token, T0)).toBeNull();
    expect(await isApiTokenActive(db, { workspaceId, id: record.id })).toBe(false);
    expect(await listApiTokens(db, { userId: "u1", workspaceId })).toEqual([]);

    const later = new Date(T0.getTime() + 60_000);
    expect(await revokeAnyApiToken(db, { actorId: "u1", workspaceId, id: record.id }, later)).toMatchObject({
      revoked: false,
    });
    expect((await storedToken(db)).revokedAt).toBe(T0.toISOString());
    expect(
      (await listApiTokens(db, { userId: "u1", workspaceId }, { includeRevoked: true }))[0]?.revokedAt,
    ).toBe(T0.toISOString());
  });

  it("rejects parallel creates of the same active name and allows reusing a revoked name", async () => {
    const db = await newDb();
    await addUser(db, "u1", "alex");
    const results = await Promise.allSettled([
      createApiToken(db, { userId: "u1", workspaceId }, "agent", T0),
      createApiToken(db, { userId: "u1", workspaceId }, "agent", T0),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const error = (rejected[0] as PromiseRejectedResult).reason as { code?: string; message?: string };
    expect(error.code).toBe("conflict");
    expect(error.message).toContain('A token named "agent" already exists');
    const rows = await db.select().from(schema.apiTokens);
    expect(rows).toHaveLength(1);

    await createApiToken(db, { userId: "u1", workspaceId }, "AGENT", T0);
    const active = (await db.select().from(schema.apiTokens)).find((row) => row.name === "agent");
    if (!active) throw new Error("active token missing");
    expect(await revokeAnyApiToken(db, { actorId: "u1", workspaceId, id: active.id }, T0)).toMatchObject({
      revoked: true,
    });
    const recreated = await createApiToken(db, { userId: "u1", workspaceId }, "agent", T0);
    expect(recreated.record.name).toBe("agent");
  });

  it("keeps keys of two accounts apart and returns each owner from verify", async () => {
    const db = await newDb();
    await addUser(db, "u1", "alex");
    await addUser(db, "u2", "blair");
    const first = await createApiToken(db, { userId: "u1", workspaceId }, "agent", T0);
    const second = await createApiToken(db, { userId: "u2", workspaceId }, "agent", T0);

    expect((await listApiTokens(db, { userId: "u1", workspaceId })).map((item) => item.id)).toEqual([
      first.record.id,
    ]);
    expect((await listApiTokens(db, { userId: "u2", workspaceId })).map((item) => item.id)).toEqual([
      second.record.id,
    ]);

    await expect(
      revokeAnyApiToken(db, { actorId: "u1", workspaceId, id: second.record.id }, T0),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(await verifyApiToken(db, second.token, T0)).toMatchObject({
      id: second.record.id,
      userId: "u2",
    });
    expect(
      await revokeAnyApiToken(db, { actorId: "u1", workspaceId, id: first.record.id }, T0),
    ).toMatchObject({ revoked: true });
    expect((await listApiTokens(db, { userId: "u2", workspaceId })).map((item) => item.id)).toEqual([
      second.record.id,
    ]);
    expect(
      (await listApiTokens(db, { userId: "u1", workspaceId }, { includeRevoked: true })).map(
        (item) => item.id,
      ),
    ).toEqual([first.record.id]);
  });
  it("refuses to create a token while the account is disabled", async () => {
    const db = await newDb();
    await addUser(db, "u1", "alex");
    await db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(sql`id = 'u1'`);
    await expect(createApiToken(db, { userId: "u1", workspaceId }, "agent", T0)).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(await db.select().from(schema.apiTokens)).toEqual([]);
  });
});
