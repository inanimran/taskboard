import type { Db } from "@taskboard/database";
import { settings, taskActivity, userSettings, userWorkspaceState } from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { normalizeTimezone } from "@taskboard/platform/timezone";
import { eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";

/** Decodes a JSON value stored in the shared settings table. */
export function decodeSettingValue(raw: unknown): unknown {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** The shared time zone from its stored JSON value, falling back to TZ or UTC. */
export function sharedTimezoneFromRaw(raw: string | null | undefined): string {
  const parsed = decodeSettingValue(raw);
  if (typeof parsed === "string") {
    const tz = normalizeTimezone(parsed);
    if (tz) return tz;
  }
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
  sharedRaw: string | null | undefined,
): { tz: string; sharedTz: string } {
  const sharedTz = sharedTimezoneFromRaw(sharedRaw);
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
    shared: sql<string | null>`(select value from settings where key = 'timezone')`,
  };
}

/** The caller's time zone and the shared one, in one query, for building a request context. */
export async function loadCtxTimezones(
  db: Db,
  userId: string | null,
): Promise<{ tz: string; sharedTz: string }> {
  const result = await db.execute<{ personal: string | null; shared_raw: string | null }>(sql`
    select
      (select timezone from user_settings where user_id = ${userId ?? ""}) as personal,
      (select value from settings where key = 'timezone') as shared_raw
  `);
  const row = result.rows[0];
  return timezonesFromRows(row?.personal ?? null, row?.shared_raw ?? null);
}

async function readSharedTimezone(db: Db): Promise<string> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, "timezone"))
    .limit(1);
  return sharedTimezoneFromRaw(row?.value);
}

/**
 * Gives a new account the rows every signed-in request reads: personal settings with its time zone
 * and a workspace state whose seen marker starts at the newest existing agent activity.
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
    .insert(userWorkspaceState)
    .values({ userId, agentSeenAt: nowIso, agentSeenSeq: seq, updatedAt: nowIso })
    .onConflictDoNothing();
}

/** Makes the browser's zone the shared one on the first setup, unless TZ is set in the environment. */
export async function setFirstSetupSharedTimezone(db: Db, timezone: string, now: Date): Promise<void> {
  if (process.env.TZ?.trim()) return;
  const normalized = normalizeTimezone(timezone);
  if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
  const nowIso = now.toISOString();
  await db
    .insert(settings)
    .values({ key: "timezone", value: JSON.stringify(normalized), updatedAt: nowIso })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(normalized), updatedAt: nowIso },
    });
}
