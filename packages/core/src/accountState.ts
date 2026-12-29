import type { Db } from "@taskboard/database";
import {
  ONLY_WORKSPACE_ID,
  taskActivity,
  userSettings,
  workspaceMembers,
  workspaces,
} from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { normalizeTimezone, type StoredWorkspace } from "@taskboard/platform/timezone";
import { eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { CtxWorkspace } from "./ctx";
import { serverDb, workspaceDb } from "./workspaceDb";

/** What runs before there is a context: finding a request's workspace, and setting up a new account. */

/** The shared time zone from its stored value, falling back to TZ or UTC. */
export function sharedTimezoneOf(stored: string | null | undefined): string {
  const tz = typeof stored === "string" ? normalizeTimezone(stored) : null;
  if (tz) return tz;
  const env = process.env.TZ?.trim();
  if (env) {
    const tz = normalizeTimezone(env);
    if (tz) return tz;
  }
  return "UTC";
}

/** The caller's zone and the workspace of a request, from the stored values. */
export function requestScopeOf(
  personal: string | null | undefined,
  stored: StoredWorkspace | null | undefined,
): { tz: string; workspace: CtxWorkspace | null } {
  const workspace = stored ? { ...stored, timezone: sharedTimezoneOf(stored.timezone) } : null;
  const fallback = workspace?.timezone ?? sharedTimezoneOf(null);
  const tz = typeof personal === "string" ? (normalizeTimezone(personal) ?? fallback) : fallback;
  return { tz, workspace };
}

const storedWorkspaceSql = (workspaceId: string) =>
  sql<StoredWorkspace | null>`(select json_build_object('id', w.id, 'slug', w.slug, 'timezone', w.timezone) from workspaces w where w.id = ${workspaceId})`;

/** SQL columns for an account's own time zone and the workspace it works in, for the sign-in lookup. */
export function requestScopeSql(userId: SQLWrapper | SQL): {
  personal: SQL<string | null>;
  workspace: SQL<StoredWorkspace | null>;
} {
  return {
    personal: sql<string | null>`(select us.timezone from user_settings us where us.user_id = ${userId})`,
    workspace: storedWorkspaceSql(ONLY_WORKSPACE_ID),
  };
}

/** The caller's time zone and workspace in one query, for building a request context. */
export async function loadRequestScope(
  db: Db,
  userId: string | null,
): Promise<{ tz: string; workspace: CtxWorkspace | null }> {
  const { personal, workspace } = requestScopeSql(sql`${userId ?? ""}`);
  const result = await db.execute<{ personal: string | null; workspace: StoredWorkspace | null }>(
    sql`select ${personal} as personal, ${workspace} as workspace`,
  );
  const row = result.rows[0];
  return requestScopeOf(row?.personal, row?.workspace);
}

/**
 * Gives a new account what every signed-in request reads: personal settings with its time zone, and
 * on its workspace membership a seen marker that starts at the newest existing agent activity.
 */
export async function initializeAccount(
  db: Db,
  userId: string,
  now: Date,
  opts: { timezone?: string | null } = {},
): Promise<void> {
  const ws = workspaceDb(db, ONLY_WORKSPACE_ID);
  let timezone: string;
  if (opts.timezone === undefined || opts.timezone === null) {
    const [row] = await ws.select({ timezone: workspaces.timezone }).from(workspaces).limit(1);
    timezone = sharedTimezoneOf(row?.timezone);
  } else {
    const normalized = normalizeTimezone(opts.timezone);
    if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
    timezone = normalized;
  }
  const nowIso = now.toISOString();
  const [latest] = await ws.select({ seq: sql<string | null>`max(${taskActivity.seq})` }).from(taskActivity);
  await serverDb(db)
    .insert(userSettings)
    .values({ userId, timezone, timeFormat: "auto", updatedAt: nowIso })
    .onConflictDoNothing();
  const marked = await ws
    .update(workspaceMembers)
    .set({ agentSeenAt: nowIso, agentSeenSeq: Number(latest?.seq ?? 0) })
    .where(eq(workspaceMembers.userId, userId));
  if (!marked.rowCount) throw new ServiceError("not_found", "That account is not in the workspace");
}

/** Makes the browser's zone the shared one on the first setup, unless TZ is set in the environment. */
export async function setFirstSetupSharedTimezone(db: Db, timezone: string, now: Date): Promise<void> {
  if (process.env.TZ?.trim()) return;
  const normalized = normalizeTimezone(timezone);
  if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
  await workspaceDb(db, ONLY_WORKSPACE_ID)
    .update(workspaces)
    .set({ timezone: normalized, updatedAt: now.toISOString() });
}
