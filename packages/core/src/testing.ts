import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { sql } from "drizzle-orm";
import type { Ctx } from "./ctx";
import { ensureAgentSeenAt } from "./settings";

/** An in-memory context for tests; callers may override any field, e.g. `tz` or a fixed clock. */
export async function createTestCtx(overrides: Partial<Ctx> = {}): Promise<Ctx> {
  let db = overrides.db;
  if (!db) {
    db = (await useTestDb()).db;
  }
  const actor = overrides.actor ?? "test";
  const userId =
    overrides.userId !== undefined ? overrides.userId : await ensureTestUser(db, testUsernameOf(actor));
  const role: Ctx["role"] =
    overrides.role !== undefined
      ? overrides.role
      : actor.startsWith("token:") || userId === null
        ? null
        : "member";
  if (overrides.role && overrides.role !== null && userId !== null) {
    await db.update(schema.users).set({ role: overrides.role }).where(sql`${schema.users.id} = ${userId}`);
  }
  const ctx: Ctx = { actor, userId, role, now: () => new Date(), tz: "UTC", ...overrides, db };
  await ensureAgentSeenAt(db, ctx.now().toISOString());
  return ctx;
}

/** The owner account a test actor belongs to; agents belong to the test owner. */
function testUsernameOf(actor: string): string {
  return actor.startsWith("token:") ? "owner" : actor.trim().toLowerCase();
}

/** A real account for tests that write an actor label; reused by name within one database. */
export async function ensureTestUser(db: Db, username: string): Promise<string> {
  const normalized = username.trim().toLowerCase();
  const [existing] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`lower(${schema.users.username}) = ${normalized}`)
    .limit(1);
  if (existing) return existing.id;
  const id = randomUUID();
  await db
    .insert(schema.users)
    .values({ id, username: normalized, email: `${normalized}@example.test`, passwordHash: "test" })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`lower(${schema.users.username}) = ${normalized}`)
    .limit(1);
  if (!row) throw new Error(`could not create test user ${username}`);
  return row.id;
}
