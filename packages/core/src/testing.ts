import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ensureTestWorkspace, TEST_WORKSPACE, useTestDb } from "@taskboard/database/testing";
import { and, eq, isNull, sql } from "drizzle-orm";
import { accountsDb, type Ctx, createCtx } from "./ctx";

/** The plain database behind a test context, to look at or prepare rows without the guard. */
export const testDb = accountsDb;

/** An in-memory context for tests; callers may override any field, e.g. `tz` or a fixed clock. */
export async function createTestCtx({
  sharedTz = "UTC",
  ...overrides
}: Partial<Ctx> & { db?: Db; sharedTz?: string } = {}): Promise<Ctx> {
  let db = overrides.db;
  if (!db) {
    db = (await useTestDb()).db;
  }
  const workspace = overrides.workspace ?? { ...TEST_WORKSPACE, name: "Test", timezone: sharedTz };
  await ensureTestWorkspace(db, workspace);
  const actor = overrides.actor ?? "test";
  const userId =
    overrides.userId !== undefined
      ? overrides.userId
      : await ensureTestUser(db, testUsernameOf(actor), workspace.id);
  const role: Ctx["role"] =
    overrides.role !== undefined
      ? overrides.role
      : actor.startsWith("token:") || userId === null
        ? null
        : "member";
  const membership = and(
    eq(schema.workspaceMembers.workspaceId, workspace.id),
    eq(schema.workspaceMembers.userId, userId ?? ""),
  );
  if (overrides.role && userId !== null) {
    await db.update(schema.users).set({ role: overrides.role }).where(eq(schema.users.id, userId));
    await db.update(schema.workspaceMembers).set({ role: overrides.role }).where(membership);
  }
  const ctx = createCtx({
    actor,
    userId,
    role,
    now: () => new Date(),
    tz: "UTC",
    workspace,
    ...overrides,
    db,
  });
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
      .where(and(membership, isNull(schema.workspaceMembers.agentSeenAt)));
  }
  return ctx;
}

/** The owner account a test actor belongs to; agents belong to the test owner. */
function testUsernameOf(actor: string): string {
  return actor.startsWith("token:") ? "owner" : actor.trim().toLowerCase();
}

/** A real account in an existing workspace, for tests that write an actor label; reused by name. */
export async function ensureTestUser(
  db: Db,
  username: string,
  workspaceId: string = TEST_WORKSPACE.id,
): Promise<string> {
  const normalized = username.trim().toLowerCase();
  await db
    .insert(schema.users)
    .values({
      id: randomUUID(),
      username: normalized,
      email: `${normalized}@example.test`,
      passwordHash: "test",
    })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`lower(${schema.users.username}) = ${normalized}`)
    .limit(1);
  if (!row) throw new Error(`could not create test user ${username}`);
  await db.insert(schema.workspaceMembers).values({ workspaceId, userId: row.id }).onConflictDoNothing();
  return row.id;
}
