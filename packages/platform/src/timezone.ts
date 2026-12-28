import type { SQL, SQLWrapper } from "drizzle-orm";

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

export type AuthZoneSql = {
  personal: SQL<string | null>;
  shared: SQL<string | null>;
};

export type AuthZones = { tz: string; sharedTz: string };

export type AuthZoneOptions = {
  /** SQL columns owned by core, added to the one authentication lookup query. */
  zones?: (userId: SQLWrapper) => AuthZoneSql;
  /** Turns the two stored values into the caller's zone and the shared zone. */
  parseZones?: (personal: string | null | undefined, sharedRaw: string | null | undefined) => AuthZones;
};

/** Fallback when no core zone parser was supplied (platform-only callers). */
export function defaultAuthZones(
  personal: string | null | undefined,
  _sharedRaw: string | null | undefined,
): AuthZones {
  const tz = typeof personal === "string" ? (normalizeTimezone(personal) ?? "UTC") : "UTC";
  return { tz, sharedTz: "UTC" };
}
