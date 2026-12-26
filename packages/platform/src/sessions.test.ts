import { createHash } from "node:crypto";
import { openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { describe, expect, it } from "vitest";
import { createSession, deleteSession, purgeExpiredSessions, validateSession } from "./sessions";
import { bootstrapUser, getUser } from "./users";

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-01-01T00:00:00.000Z");

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error("expected a row");
  return row;
}

async function setup() {
  const db = openDb(":memory:");
  await bootstrapUser(db, { username: "alex", password: "correct horse" }, { cost: 2 ** 10 });
  const row = first(db.select().from(schema.users).all());
  const user = getUser(db, row.id);
  if (!user) throw new Error("user missing");
  return { db, user };
}

describe("sessions", () => {
  it("stores only the token hash, slides expiry after a day, and rejects expired sessions", async () => {
    const { db, user } = await setup();
    const token = createSession(db, user.id, { now: T0 });

    const stored = first(db.select().from(schema.sessions).all());
    expect(stored.id).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored.id).not.toBe(token);

    const sameDay = new Date(T0.getTime() + 12 * 60 * 60 * 1000);
    expect(validateSession(db, token, sameDay)?.id).toBe(user.id);
    expect(db.select().from(schema.sessions).get()?.expiresAt).toBe(
      new Date(T0.getTime() + 30 * DAY_MS).toISOString(),
    );

    const nextDay = new Date(T0.getTime() + DAY_MS + 60_000);
    expect(validateSession(db, token, nextDay)?.id).toBe(user.id);
    const row = first(db.select().from(schema.sessions).all());
    expect(row.expiresAt).toBe(new Date(nextDay.getTime() + 30 * DAY_MS).toISOString());
    expect(row.lastSeenAt).toBe(nextDay.toISOString());

    const shortToken = createSession(db, user.id, { now: T0, ttlDays: 1 });
    const expiredAt = new Date(T0.getTime() + DAY_MS + 1);
    expect(validateSession(db, shortToken, expiredAt)).toBeNull();
  });

  it("deletes one session and purges expired ones", async () => {
    const { db, user } = await setup();
    const first = createSession(db, user.id, { now: T0 });
    const second = createSession(db, user.id, { now: T0 });

    deleteSession(db, first);
    expect(validateSession(db, first, T0)).toBeNull();
    expect(validateSession(db, second, T0)?.id).toBe(user.id);

    createSession(db, user.id, { now: T0, ttlDays: 1 });
    createSession(db, user.id, { now: T0, ttlDays: 2 });
    const afterFirstExpiry = new Date(T0.getTime() + 1.5 * DAY_MS);
    expect(purgeExpiredSessions(db, afterFirstExpiry)).toBe(1);
    expect(db.select().from(schema.sessions).all()).toHaveLength(2);
  });
});
