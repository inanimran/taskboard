import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { desc, eq, lte } from "drizzle-orm";
import type { Ctx } from "./ctx";

const WS = schema.userWorkspaceState;
const A = schema.taskActivity;
const U = schema.users;

export type AgentSeenCursor = { at: string; seq: number };

/** The marker for a person who has never stored one: from their account's creation. */
export async function markerFromAccountCreation(
  db: Db,
  userId: string,
  nowIso: string,
): Promise<AgentSeenCursor> {
  const [user] = await db.select({ createdAt: U.createdAt }).from(U).where(eq(U.id, userId)).limit(1);
  const at = user?.createdAt ?? nowIso;
  const [latest] = await db.select({ seq: A.seq }).from(A).where(lte(A.at, at)).orderBy(desc(A.seq)).limit(1);
  return { at, seq: Number(latest?.seq ?? 0) };
}

/** The stored marker only, or null when the row or either value is missing. */
export async function storedAgentSeenCursor(db: Db, userId: string | null): Promise<AgentSeenCursor | null> {
  if (!userId) return null;
  const [row] = await db
    .select({ at: WS.agentSeenAt, seq: WS.agentSeenSeq })
    .from(WS)
    .where(eq(WS.userId, userId))
    .limit(1);
  if (row && row.at !== null && row.seq !== null) {
    return { at: row.at, seq: Number(row.seq) };
  }
  return null;
}

/** The stored marker, or the account-creation marker when none is stored yet. */
export async function readAgentSeenCursor(
  db: Db,
  userId: string | null,
  nowIso: string,
): Promise<AgentSeenCursor | null> {
  if (!userId) return null;
  return (await storedAgentSeenCursor(db, userId)) ?? (await markerFromAccountCreation(db, userId, nowIso));
}

/** The caller's stored seen marker, counting from account creation when missing or null. */
export async function getAgentSeenCursor(ctx: Ctx): Promise<AgentSeenCursor | null> {
  if (!ctx.userId) return null;
  return await readAgentSeenCursor(ctx.db, ctx.userId, ctx.now().toISOString());
}

/** Stores the caller's agent seen marker without touching their default board. */
export async function storeAgentSeenCursor(
  ctx: Ctx,
  cursor: AgentSeenCursor,
  updatedAtIso: string,
): Promise<void> {
  if (!ctx.userId) throw new ServiceError("forbidden", "An account is needed to mark changes seen");
  await ctx.db
    .insert(WS)
    .values({
      userId: ctx.userId,
      agentSeenAt: cursor.at,
      agentSeenSeq: Math.max(0, Math.floor(cursor.seq)),
      updatedAt: updatedAtIso,
    })
    .onConflictDoUpdate({
      target: WS.userId,
      set: {
        agentSeenAt: cursor.at,
        agentSeenSeq: Math.max(0, Math.floor(cursor.seq)),
        updatedAt: updatedAtIso,
      },
    });
}
