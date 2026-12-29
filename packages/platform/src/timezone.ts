import type { UserRole } from "@taskboard/database/schema";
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

/** The workspace a request works in, with its time zone. */
export type RequestWorkspace = { id: string; slug: string; timezone: string };
export type StoredWorkspace = { id: string; slug: string; timezone: string | null; role: UserRole };

/** `role` is the caller's in that workspace; both are null for an account that is in none. */
export type RequestScope = { tz: string; workspace: RequestWorkspace | null; role: UserRole | null };

export type RequestScopeOptions = {
  /** SQL columns owned by core, added to the one authentication lookup query. */
  scopeSql?: (
    userId: SQLWrapper,
    keyWorkspaceId?: SQLWrapper,
  ) => {
    personal: SQL<string | null>;
    workspace: SQL<StoredWorkspace | null>;
  };
  /** Turns the two stored values into the caller's zone and workspace. */
  parseScope?: (
    personal: string | null | undefined,
    workspace: StoredWorkspace | null | undefined,
  ) => RequestScope;
};

/** Fallback when core did not supply a parser (platform-only callers). */
export function defaultRequestScope(personal: string | null | undefined): RequestScope {
  const tz = typeof personal === "string" ? (normalizeTimezone(personal) ?? "UTC") : "UTC";
  return { tz, workspace: null, role: null };
}
