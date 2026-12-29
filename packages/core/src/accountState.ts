import type { Db } from "@taskboard/database";
import {
  ONLY_WORKSPACE_ID,
  taskActivity,
  userSettings,
  workspaceMembers,
  workspaces,
} from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { normalizeTimezone } from "@taskboard/platform/timezone";
import { and, eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";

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

/** The caller's zone and the shared one, given the two stored values. */
export function timezonesFromRows(
  personal: string | null | undefined,
  shared: string | null | undefined,
): { tz: string; sharedTz: string } {
  const sharedTz = sharedTimezoneOf(shared);
  const tz = typeof personal === "string" ? (normalizeTimezone(personal) ?? sharedTz) : sharedTz;
  return { tz, sharedTz };
}

/** SQL columns for one account's personal timezone and the shared timezone, owned by core. */
export function authTimezonesSql(userId: SQLWrapper | SQL): {
  personal: SQL<string | null>;
  shared: SQL<string | null>;
} {
  return {
    personal: sql<string | null>`(select timezone from user_settings where user_id = ${userId})`,
    shared: sql<string | null>`(select timezone from workspaces where id = ${ONLY_WORKSPACE_ID})`,
  };
}

/** The caller's time zone and the shared one, in one query, for building a request context. */
export async function loadCtxTimezones(
  db: Db,
  userId: string | null,
): Promise<{ tz: string; sharedTz: string }> {
  const result = await db.execute<{ personal: string | null; shared: string | null }>(sql`
    select
      (select timezone from user_settings where user_id = ${userId ?? ""}) as personal,
      (select timezone from workspaces where id = ${ONLY_WORKSPACE_ID}) as shared
  `);
  const row = result.rows[0];
  return timezonesFromRows(row?.personal ?? null, row?.shared ?? null);
}

async function readSharedTimezone(db: Db): Promise<string> {
  const [row] = await db
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, ONLY_WORKSPACE_ID))
    .limit(1);
  return sharedTimezoneOf(row?.timezone);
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
  let timezone: string;
  if (opts.timezone === undefined || opts.timezone === null) {
    timezone = await readSharedTimezone(db);
  } else {
    const normalized = normalizeTimezone(opts.timezone);
    if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
    timezone = normalized;
  }
  const nowIso = now.toISOString();
  const [latest] = await db.select({ seq: sql<string | null>`max(${taskActivity.seq})` }).from(taskActivity);
  const seq = Number(latest?.seq ?? 0);
  await db
    .insert(userSettings)
    .values({ userId, timezone, timeFormat: "auto", updatedAt: nowIso })
    .onConflictDoNothing();
  await db
    .update(workspaceMembers)
    .set({ agentSeenAt: nowIso, agentSeenSeq: seq })
    .where(and(eq(workspaceMembers.workspaceId, ONLY_WORKSPACE_ID), eq(workspaceMembers.userId, userId)));
}

/** Makes the browser's zone the shared one on the first setup, unless TZ is set in the environment. */
export async function setFirstSetupSharedTimezone(db: Db, timezone: string, now: Date): Promise<void> {
  if (process.env.TZ?.trim()) return;
  const normalized = normalizeTimezone(timezone);
  if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
  await db
    .update(workspaces)
    .set({ timezone: normalized, updatedAt: now.toISOString() })
    .where(eq(workspaces.id, ONLY_WORKSPACE_ID));
}
