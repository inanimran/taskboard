import { createHash } from "node:crypto";
import { openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { describe, expect, it } from "vitest";
import { createApiToken, isApiTokenActive, listApiTokens, revokeApiToken, verifyApiToken } from "./tokens";

const T0 = new Date("2026-01-01T00:00:00.000Z");

function storedToken(db: ReturnType<typeof openDb>) {
  const row = db.select().from(schema.apiTokens).all()[0];
  if (!row) throw new Error("token row missing");
  return row;
}

describe("API tokens", () => {
  it("stores only the hash and prefix, verifies by token, and throttles lastUsedAt", () => {
    const db = openDb(":memory:");
    const { token, record } = createApiToken(db, "laptop agent", T0);

    expect(token.startsWith("tb_")).toBe(true);
    expect(record.prefix).toBe(token.slice(3, 11));
    expect(record).not.toHaveProperty("tokenHash");

    const stored = storedToken(db);
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored.tokenHash).not.toBe(token);
    expect(JSON.stringify(stored)).not.toContain(token);

    const listed = listApiTokens(db);
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("tokenHash");

    expect(verifyApiToken(db, "tb_not-a-real-token", T0)).toBeNull();

    const firstUse = new Date(T0.getTime() + 5_000);
    expect(verifyApiToken(db, token, firstUse)?.id).toBe(record.id);
    expect(db.select().from(schema.apiTokens).get()?.lastUsedAt).toBe(firstUse.toISOString());

    verifyApiToken(db, token, new Date(firstUse.getTime() + 30_000));
    expect(db.select().from(schema.apiTokens).get()?.lastUsedAt).toBe(firstUse.toISOString());

    const aMinuteLater = new Date(firstUse.getTime() + 60_000);
    verifyApiToken(db, token, aMinuteLater);
    expect(db.select().from(schema.apiTokens).get()?.lastUsedAt).toBe(aMinuteLater.toISOString());
  });

  it("rejects revoked tokens and keeps the first revocation timestamp", () => {
    const db = openDb(":memory:");
    const { token, record } = createApiToken(db, "agent", T0);

    expect(revokeApiToken(db, record.id, T0)).toBe(true);
    expect(verifyApiToken(db, token, T0)).toBeNull();
    expect(isApiTokenActive(db, record.id)).toBe(false);
    expect(listApiTokens(db)).toEqual([]);

    const later = new Date(T0.getTime() + 60_000);
    expect(revokeApiToken(db, record.id, later)).toBe(false);
    expect(db.select().from(schema.apiTokens).get()?.revokedAt).toBe(T0.toISOString());
    expect(listApiTokens(db, { includeRevoked: true })[0]?.revokedAt).toBe(T0.toISOString());
  });
});
