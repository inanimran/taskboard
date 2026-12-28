import { createHash } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  changePasswordAndCreateSession,
  createSession,
  deleteSession,
  loginWithSession,
  purgeExpiredSessions,
  validateSession,
  validateSessionState,
} from "./sessions";
import { bootstrapUser, getUser, setUserCredentials, verifyLoginWithHash } from "./users";

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-01-01T00:00:00.000Z");

const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb() {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error("expected a row");
  return row;
}

async function setup() {
  const db = await newDb();
  await bootstrapUser(
    db,
    { username: "alex", email: "alex@example.com", password: "correct horse" },
    { cost: 2 ** 10 },
  );
  const row = first(await db.select().from(schema.users));
  const user = await getUser(db, row.id);
  if (!user) throw new Error("user missing");
  return { db, user };
}

describe("sessions", () => {
  it("stores only the token hash, slides expiry after a day, and rejects expired sessions", async () => {
    const { db, user } = await setup();
    const token = await createSession(db, user.id, { now: T0 });

    const stored = first(await db.select().from(schema.sessions));
    expect(stored.id).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored.id).not.toBe(token);

    const sameDay = new Date(T0.getTime() + 12 * 60 * 60 * 1000);
    expect((await validateSession(db, token, sameDay))?.id).toBe(user.id);
    expect(first(await db.select().from(schema.sessions)).expiresAt).toBe(
      new Date(T0.getTime() + 30 * DAY_MS).toISOString(),
    );

    const nextDay = new Date(T0.getTime() + DAY_MS + 60_000);
    expect((await validateSession(db, token, nextDay))?.id).toBe(user.id);
    const row = first(await db.select().from(schema.sessions));
    expect(row.expiresAt).toBe(new Date(nextDay.getTime() + 30 * DAY_MS).toISOString());
    expect(row.lastSeenAt).toBe(nextDay.toISOString());

    const shortToken = await createSession(db, user.id, { now: T0, ttlDays: 1 });
    const expiredAt = new Date(T0.getTime() + DAY_MS + 1);
    expect(await validateSession(db, shortToken, expiredAt)).toBeNull();
  });

  it("deletes one session and purges expired ones", async () => {
    const { db, user } = await setup();
    const first = await createSession(db, user.id, { now: T0 });
    const second = await createSession(db, user.id, { now: T0 });

    await deleteSession(db, first);
    expect(await validateSession(db, first, T0)).toBeNull();
    expect((await validateSession(db, second, T0))?.id).toBe(user.id);

    await createSession(db, user.id, { now: T0, ttlDays: 1 });
    await createSession(db, user.id, { now: T0, ttlDays: 2 });
    const afterFirstExpiry = new Date(T0.getTime() + 1.5 * DAY_MS);
    expect(await purgeExpiredSessions(db, afterFirstExpiry)).toBe(1);
    expect(await db.select().from(schema.sessions)).toHaveLength(2);
  });

  it("does not keep a session created from an old password after the password changes", async () => {
    const { db, user } = await setup();
    expect(await verifyLoginWithHash(db, "alex", "correct horse", { cost: 2 ** 10 })).not.toBeNull();

    await setUserCredentials(db, user.id, { password: "new correct horse" }, { cost: 2 ** 10 });
    expect(await db.select().from(schema.sessions)).toHaveLength(0);
    expect(await loginWithSession(db, "alex", "correct horse", T0, { cost: 2 ** 10 })).toBeNull();

    const signedIn = await loginWithSession(db, "alex", "new correct horse", T0, { cost: 2 ** 10 });
    expect(signedIn?.user.id).toBe(user.id);
    expect(await validateSession(db, signedIn?.sessionToken ?? "", T0)).toMatchObject({ id: user.id });
  });

  it("rejects existing and newly created sessions while the account is disabled", async () => {
    const { db, user } = await setup();
    const token = await createSession(db, user.id, { now: T0 });
    await db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(eq(schema.users.id, user.id));

    expect(await validateSessionState(db, token, T0)).toBeNull();
    expect(await loginWithSession(db, "alex", "correct horse", T0, { cost: 2 ** 10 })).toBeNull();
    expect(await db.select().from(schema.sessions)).toHaveLength(1);
  });

  it("changes the password and creates the new session in one transaction", async () => {
    const { db, user } = await setup();
    const oldToken = await createSession(db, user.id, { now: T0 });
    const verified = await verifyLoginWithHash(db, "alex", "correct horse", { cost: 2 ** 10 });
    if (!verified) throw new Error("login should verify");

    await db.execute(
      sql.raw(
        "create function fail_session_insert() returns trigger language plpgsql as $$ begin raise exception 'forced session failure'; end $$;",
      ),
    );
    await db.execute(
      sql.raw(
        "create trigger fail_session_insert before insert on sessions for each row execute function fail_session_insert();",
      ),
    );
    await expect(
      changePasswordAndCreateSession(
        db,
        {
          userId: user.id,
          currentPasswordHash: verified.passwordHash,
          nextPassword: "new correct horse",
          now: T0,
        },
        { cost: 2 ** 10 },
      ),
    ).rejects.toThrow();

    expect(await verifyLoginWithHash(db, "alex", "correct horse", { cost: 2 ** 10 })).not.toBeNull();
    expect(await verifyLoginWithHash(db, "alex", "new correct horse", { cost: 2 ** 10 })).toBeNull();
    expect(await validateSession(db, oldToken, T0)).toMatchObject({ id: user.id });
    expect(await db.select().from(schema.sessions)).toHaveLength(1);

    await db.execute(sql.raw("drop trigger fail_session_insert on sessions"));
    await db.execute(sql.raw("drop function fail_session_insert()"));
    const changed = await changePasswordAndCreateSession(
      db,
      {
        userId: user.id,
        currentPasswordHash: verified.passwordHash,
        nextPassword: "new correct horse",
        now: T0,
      },
      { cost: 2 ** 10 },
    );
    expect(changed?.user.id).toBe(user.id);
    expect(await validateSession(db, oldToken, T0)).toBeNull();
    expect(await validateSession(db, changed?.sessionToken ?? "", T0)).toMatchObject({ id: user.id });
  });
  it("checks disabled before prolonging a session and returns no state when the slide hits no row", async () => {
    const { db, user } = await setup();
    const token = await createSession(db, user.id, { now: T0 });
    const originalExpiry = new Date(T0.getTime() + 30 * DAY_MS).toISOString();
    await db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(eq(schema.users.id, user.id));
    expect(await validateSessionState(db, token, new Date(T0.getTime() + 2 * DAY_MS))).toBeNull();
    const disabledRow = first(await db.select().from(schema.sessions));
    expect(disabledRow.expiresAt).toBe(originalExpiry);
    expect(disabledRow.lastSeenAt).toBe(T0.toISOString());

    await db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, user.id));
    await db.execute(
      sql.raw(
        "create function skip_session_update() returns trigger language plpgsql as $$ begin return null; end $$;",
      ),
    );
    await db.execute(
      sql.raw(
        "create trigger skip_session_update before update on sessions for each row execute function skip_session_update();",
      ),
    );
    expect(await validateSessionState(db, token, new Date(T0.getTime() + 2 * DAY_MS))).toBeNull();
    const skippedRow = first(await db.select().from(schema.sessions));
    expect(skippedRow.expiresAt).toBe(originalExpiry);
  });
});
