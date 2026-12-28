import { useTestDb } from "@taskboard/database/testing";
import type { Ctx } from "./ctx";
import { ensureAgentSeenAt } from "./settings";

/** An in-memory context for tests; callers may override any field, e.g. `tz` or a fixed clock. */
export async function createTestCtx(overrides: Partial<Ctx> = {}): Promise<Ctx> {
  let db = overrides.db;
  if (!db) {
    db = (await useTestDb()).db;
  }
  const ctx: Ctx = { actor: "test", now: () => new Date(), tz: "UTC", ...overrides, db };
  await ensureAgentSeenAt(db, ctx.now().toISOString());
  return ctx;
}
