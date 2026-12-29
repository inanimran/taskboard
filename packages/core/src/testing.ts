import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ensureTestWorkspace, useTestDb } from "@taskboard/database/testing";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "./ctx";

/** An in-memory context for tests; callers may override any field, e.g. `tz` or a fixed clock. */
export async function createTestCtx(overrides: Partial<Ctx> = {}): Promise<Ctx> {
  let db = overrides.db;
  if (!db) {
    db = (await useTestDb()).db;
  }
  await ensureTestWorkspace(db);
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
    await db.update(schema.users).set({ role: overrides.role }).where(eq(schema.users.id, userId));
    await db
      .update(schema.workspaceMembers)
      .set({ role: overrides.role })
      .where(eq(schema.workspaceMembers.userId, userId));
  }
  const ctx: Ctx = {
    actor,
    userId,
    role,
    now: () => new Date(),
    tz: "UTC",
    sharedTz: "UTC",
    ...overrides,
    db,
  };
  if (userId !== null) {
    const nowIso = ctx.now().toISOString();
    await db
      .insert(schema.userSettings)
      .values({ userId, timezone: ctx.tz, timeFormat: "auto", updatedAt: nowIso })
      .onConflictDoUpdate({
        target: schema.userSettings.userId,
        set: { timezone: ctx.tz, updatedAt: nowIso },
      });
    const [latest] = await db
      .select({ seq: sql<string | null>`max(${schema.taskActivity.seq})` })
      .from(schema.taskActivity);
    await db
      .update(schema.workspaceMembers)
      .set({ agentSeenAt: nowIso, agentSeenSeq: Number(latest?.seq ?? 0) })
      .where(and(eq(schema.workspaceMembers.userId, userId), isNull(schema.workspaceMembers.agentSeenAt)));
  }
  return ctx;
}

/** The owner account a test actor belongs to; agents belong to the test owner. */
function testUsernameOf(actor: string): string {
  return actor.startsWith("token:") ? "owner" : actor.trim().toLowerCase();
}

/** A real account, in the workspace, for tests that write an actor label; reused by name within one database. */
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
  await ensureTestWorkspace(db);
  await db
    .insert(schema.workspaceMembers)
    .values({ workspaceId: schema.ONLY_WORKSPACE_ID, userId: row.id })
    .onConflictDoNothing();
  return row.id;
}
