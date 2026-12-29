import type { Db } from "@taskboard/database";
import { taskActivity, userSettings, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { normalizeTimezone, type RequestScope, type StoredWorkspace } from "@taskboard/platform/timezone";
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

/** The caller's zone, workspace and role in it for a request, from the stored values. */
export function requestScopeOf(
  personal: string | null | undefined,
  stored: StoredWorkspace | null | undefined,
): RequestScope {
  const workspace = stored
    ? { id: stored.id, slug: stored.slug, timezone: sharedTimezoneOf(stored.timezone) }
    : null;
  const fallback = workspace?.timezone ?? sharedTimezoneOf(null);
  const tz = typeof personal === "string" ? (normalizeTimezone(personal) ?? fallback) : fallback;
  return { tz, workspace, role: stored?.role ?? null };
}

/**
 * SQL columns for an account's own time zone and the workspace it works in, for the sign-in lookup:
 * the one a key is for, else the one the account joined first. An archived one is left out.
 */
export function requestScopeSql(
  userId: SQLWrapper,
  keyWorkspaceId?: SQLWrapper,
): { personal: SQL<string | null>; workspace: SQL<StoredWorkspace | null> } {
  const only = keyWorkspaceId ? sql`w.id = ${keyWorkspaceId}` : sql`true`;
  return {
    personal: sql<string | null>`(select us.timezone from user_settings us where us.user_id = ${userId})`,
    workspace: sql<StoredWorkspace | null>`(
      select json_build_object('id', w.id, 'slug', w.slug, 'timezone', w.timezone, 'role', m.role)
      from workspace_members m join workspaces w on w.id = m.workspace_id
      where m.user_id = ${userId} and w.archived_at is null and ${only}
      order by m.joined_at, w.id limit 1
    )`,
  };
}

/** An account's time zone and workspace in one query, for building a request context. */
export async function loadRequestScope(db: Db, userId: string): Promise<RequestScope> {
  const { personal, workspace } = requestScopeSql(sql`${userId}`);
  const result = await db.execute<{ personal: string | null; workspace: StoredWorkspace | null }>(
    sql`select ${personal} as personal, ${workspace} as workspace`,
  );
  const row = result.rows[0];
  return requestScopeOf(row?.personal, row?.workspace);
}

/** Every workspace, for work that nobody asked for, such as reminders. */
export async function listAllWorkspaces(db: Db): Promise<(CtxWorkspace & { archived: boolean })[]> {
  const rows = await db.select().from(workspaces).orderBy(workspaces.createdAt, workspaces.id);
  return rows.map(({ id, slug, timezone, archivedAt }) => ({
    id,
    slug,
    timezone: sharedTimezoneOf(timezone),
    archived: archivedAt !== null,
  }));
}

/**
 * Gives a new account what every signed-in request reads: personal settings with its time zone, and
 * on its workspace membership a seen marker that starts at the newest existing agent activity.
 */
export async function initializeAccount(
  db: Db,
  { userId, workspaceId }: { userId: string; workspaceId: string },
  now: Date,
  opts: { timezone?: string | null } = {},
): Promise<void> {
  const ws = workspaceDb(db, workspaceId);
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
export async function setFirstSetupSharedTimezone(
  db: Db,
  workspaceId: string,
  timezone: string,
  now: Date,
): Promise<void> {
  if (process.env.TZ?.trim()) return;
  const normalized = normalizeTimezone(timezone);
  if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
  await workspaceDb(db, workspaceId).updateSettings({ timezone: normalized, updatedAt: now.toISOString() });
}
