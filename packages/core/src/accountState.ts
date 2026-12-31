import type { Db } from "@taskboard/database";
import { taskActivity, userSettings, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import {
  normalizeTimezone,
  type RequestScope,
  type RequestScopeOptions,
  type StoredWorkspace,
} from "@taskboard/platform/timezone";
import { eq, type SQLWrapper, sql } from "drizzle-orm";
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
    ? {
        id: stored.id,
        slug: stored.slug,
        name: stored.name,
        timezone: sharedTimezoneOf(stored.timezone),
      }
    : null;
  const fallback = workspace?.timezone ?? sharedTimezoneOf(null);
  const tz = typeof personal === "string" ? (normalizeTimezone(personal) ?? fallback) : fallback;
  return { tz, workspace, role: stored?.role ?? null, archived: stored?.archived ?? false };
}

/** What a request with a key may call the workspace of that key. No address can start with this. */
export const OWN_WORKSPACE = "_self";

/**
 * SQL columns for an account's own time zone and the workspace a request names, for the sign-in
 * lookup. `ref` is its address or id, or a file in it. A key only ever finds the workspace it is for,
 * and without a `ref` that one.
 */
export function requestScopeSql(
  ref: string | { file: string } | null,
): NonNullable<RequestScopeOptions["scopeSql"]> {
  return (userId, keyWorkspaceId) => {
    if (typeof ref === "object" && ref !== null) {
      const { file } = ref;
      return scopeColumns(userId, {
        which: sql`exists (select 1 from files f where f.workspace_id = w.id and f.id = ${file})
          ${keyWorkspaceId ? sql`and w.id = ${keyWorkspaceId}` : sql``}`,
      });
    }
    const named = ref === null ? sql`false` : sql`(w.id = ${ref} or lower(w.slug) = lower(${ref}))`;
    const which = !keyWorkspaceId
      ? named
      : ref === null || ref === OWN_WORKSPACE
        ? sql`w.id = ${keyWorkspaceId}`
        : sql`w.id = ${keyWorkspaceId} and ${named}`;
    return scopeColumns(userId, { which, first: sql`(w.id = ${ref ?? ""}) desc` });
  };
}

function scopeColumns(
  userId: SQLWrapper,
  { which, first = sql`w.id` }: { which: SQLWrapper; first?: SQLWrapper },
) {
  return {
    personal: sql<string | null>`(select us.timezone from user_settings us where us.user_id = ${userId})`,
    workspace: sql<StoredWorkspace | null>`(
      select json_build_object('id', w.id, 'slug', w.slug, 'name', w.name, 'timezone', w.timezone,
        'role', m.role, 'archived', w.archived_at is not null)
      from workspace_members m join workspaces w on w.id = m.workspace_id
      where m.user_id = ${userId} and ${which}
      order by ${first}
      limit 1
    )`,
  };
}

/** Every workspace, for work that nobody asked for, such as reminders. */
export async function listAllWorkspaces(db: Db): Promise<(CtxWorkspace & { archived: boolean })[]> {
  const rows = await db.select().from(workspaces).orderBy(workspaces.createdAt, workspaces.id);
  return rows.map(({ id, slug, name, timezone, archivedAt }) => ({
    id,
    slug,
    name,
    timezone: sharedTimezoneOf(timezone),
    archived: archivedAt !== null,
  }));
}

/**
 * Gives a new account what every signed-in request reads: personal settings with its time zone, and
 * on its membership, when it has one, a seen marker that starts at the newest existing agent activity.
 */
export async function initializeAccount(
  db: Db,
  { userId, workspaceId }: { userId: string; workspaceId: string | null },
  now: Date,
  opts: { timezone?: string | null } = {},
): Promise<void> {
  const ws = workspaceId === null ? null : workspaceDb(db, workspaceId);
  let timezone: string;
  if (opts.timezone === undefined || opts.timezone === null) {
    const [row] = (await ws?.select({ timezone: workspaces.timezone }).from(workspaces).limit(1)) ?? [];
    timezone = sharedTimezoneOf(row?.timezone);
  } else {
    const normalized = normalizeTimezone(opts.timezone);
    if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
    timezone = normalized;
  }
  const nowIso = now.toISOString();
  await serverDb(db)
    .insert(userSettings)
    .values({ userId, timezone, timeFormat: "auto", updatedAt: nowIso })
    .onConflictDoNothing();
  if (!ws) return;
  const [latest] = await ws.select({ seq: sql<string | null>`max(${taskActivity.seq})` }).from(taskActivity);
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
