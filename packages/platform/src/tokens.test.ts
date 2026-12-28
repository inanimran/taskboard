import { createHash } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createApiToken, isApiTokenActive, listApiTokens, revokeApiToken, verifyApiToken } from "./tokens";

const T0 = new Date("2026-01-01T00:00:00.000Z");

const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

async function storedToken(db: Db) {
  const row = (await db.select().from(schema.apiTokens))[0];
  if (!row) throw new Error("token row missing");
  return row;
}

describe("API tokens", () => {
  it("stores only the hash and prefix, verifies by token, and throttles lastUsedAt", async () => {
    const db = await newDb();
    const { token, record } = await createApiToken(db, "laptop agent", T0);

    expect(token.startsWith("tb_")).toBe(true);
    expect(record.prefix).toBe(token.slice(3, 11));
    expect(record).not.toHaveProperty("tokenHash");

    const stored = await storedToken(db);
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored.tokenHash).not.toBe(token);
    expect(JSON.stringify(stored)).not.toContain(token);

    const listed = await listApiTokens(db);
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("tokenHash");

    expect(await verifyApiToken(db, "tb_not-a-real-token", T0)).toBeNull();

    const firstUse = new Date(T0.getTime() + 5_000);
    expect((await verifyApiToken(db, token, firstUse))?.id).toBe(record.id);
    expect((await storedToken(db)).lastUsedAt).toBe(firstUse.toISOString());

    await verifyApiToken(db, token, new Date(firstUse.getTime() + 30_000));
    expect((await storedToken(db)).lastUsedAt).toBe(firstUse.toISOString());

    const aMinuteLater = new Date(firstUse.getTime() + 60_000);
    await verifyApiToken(db, token, aMinuteLater);
    expect((await storedToken(db)).lastUsedAt).toBe(aMinuteLater.toISOString());
  });

  it("rejects revoked tokens and keeps the first revocation timestamp", async () => {
    const db = await newDb();
    const { token, record } = await createApiToken(db, "agent", T0);

    expect(await revokeApiToken(db, record.id, T0)).toBe(true);
    expect(await verifyApiToken(db, token, T0)).toBeNull();
    expect(await isApiTokenActive(db, record.id)).toBe(false);
    expect(await listApiTokens(db)).toEqual([]);

    const later = new Date(T0.getTime() + 60_000);
    expect(await revokeApiToken(db, record.id, later)).toBe(false);
    expect((await storedToken(db)).revokedAt).toBe(T0.toISOString());
    expect((await listApiTokens(db, { includeRevoked: true }))[0]?.revokedAt).toBe(T0.toISOString());
  });

  it("rejects parallel creates of the same active name and allows reusing a revoked name", async () => {
    const db = await newDb();
    const results = await Promise.allSettled([
      createApiToken(db, "agent", T0),
      createApiToken(db, "agent", T0),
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

    await createApiToken(db, "AGENT", T0);
    const active = (await db.select().from(schema.apiTokens)).find((row) => row.name === "agent");
    if (!active) throw new Error("active token missing");
    expect(await revokeApiToken(db, active.id, T0)).toBe(true);
    const recreated = await createApiToken(db, "agent", T0);
    expect(recreated.record.name).toBe("agent");
  });
});
