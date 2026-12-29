import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { desc, eq, lte } from "drizzle-orm";
import type { Ctx } from "./ctx";

const M = schema.workspaceMembers;
const A = schema.taskActivity;
const U = schema.users;

export type AgentSeenCursor = { at: string; seq: number };

/** The marker for a person who has never stored one: from their account's creation. */
export async function markerFromAccountCreation(ctx: Ctx, userId: string): Promise<AgentSeenCursor> {
  const [user] = await ctx.server.select({ createdAt: U.createdAt }).from(U).where(eq(U.id, userId)).limit(1);
  const at = user?.createdAt ?? ctx.now().toISOString();
  const [latest] = await ctx.ws
    .select({ seq: A.seq })
    .from(A)
    .where(lte(A.at, at))
    .orderBy(desc(A.seq))
    .limit(1);
  return { at, seq: Number(latest?.seq ?? 0) };
}

/** The stored marker only, or null when either value is missing. */
export async function storedAgentSeenCursor(ctx: Ctx, userId: string): Promise<AgentSeenCursor | null> {
  const [row] = await ctx.ws
    .select({ at: M.agentSeenAt, seq: M.agentSeenSeq })
    .from(M)
    .where(eq(M.userId, userId))
    .limit(1);
  if (row && row.at !== null && row.seq !== null) return { at: row.at, seq: Number(row.seq) };
  return null;
}

/** The caller's stored seen marker, counting from account creation when missing or null. */
export async function getAgentSeenCursor(ctx: Ctx): Promise<AgentSeenCursor | null> {
  if (!ctx.userId) return null;
  return (await storedAgentSeenCursor(ctx, ctx.userId)) ?? (await markerFromAccountCreation(ctx, ctx.userId));
}

/** Stores the caller's agent seen marker without touching their default board. */
export async function storeAgentSeenCursor(ctx: Ctx, cursor: AgentSeenCursor): Promise<void> {
  if (!ctx.userId) throw new ServiceError("forbidden", "An account is needed to mark changes seen");
  const marked = await ctx.ws
    .update(M)
    .set({ agentSeenAt: cursor.at, agentSeenSeq: Math.max(0, Math.floor(cursor.seq)) })
    .where(eq(M.userId, ctx.userId));
  if (!marked.rowCount) throw new ServiceError("not_found", "That account is not in the workspace");
}
