import type { Db } from "@taskboard/database";
import { settings, taskActivity, userSettings, userWorkspaceState } from "@taskboard/database/schema";
import { eq, sql } from "drizzle-orm";
import { ServiceError } from "./errors";

const TIMEZONE_MAX = 64;

/** The IANA time zone name `value` resolves to, or null when it is not a valid zone name. */
export function normalizeTimezone(value: string): string | null {
  const name = value.trim();
  if (!name || name.length > TIMEZONE_MAX || name.startsWith("+") || name.startsWith("-")) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone || name;
  } catch {
    return null;
  }
}

function validateTimezone(value: string): string {
  const normalized = normalizeTimezone(value);
  if (!normalized) throw new ServiceError("invalid", "Unknown timezone");
  return normalized;
}

/** The shared time zone from its stored JSON value, falling back to TZ or UTC. */
function sharedTimezoneFromRaw(raw: string | null | undefined): string {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "string") {
        const tz = normalizeTimezone(parsed);
        if (tz) return tz;
      }
    } catch {
      // A corrupt stored value falls back to the environment.
    }
  }
  const env = process.env.TZ?.trim();
  if (env) {
    const tz = normalizeTimezone(env);
    if (tz) return tz;
  }
  return "UTC";
}

/** The shared time zone stored in settings, falling back to TZ or UTC. */
async function readSharedTimezone(db: Db): Promise<string> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, "timezone"))
    .limit(1);
  return sharedTimezoneFromRaw(row?.value);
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
  const timezone =
    opts.timezone === undefined || opts.timezone === null
      ? await readSharedTimezone(db)
      : validateTimezone(opts.timezone);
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
  const normalized = validateTimezone(timezone);
  const nowIso = now.toISOString();
  await db
    .insert(settings)
    .values({ key: "timezone", value: JSON.stringify(normalized), updatedAt: nowIso })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(normalized), updatedAt: nowIso },
    });
}
