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
export type RequestWorkspace = { id: string; slug: string; name: string; timezone: string };
export type StoredWorkspace = Omit<RequestWorkspace, "timezone"> & {
  timezone: string | null;
  role: UserRole;
  archived: boolean;
};

/**
 * `workspace` is null when a request names none, or one its caller is not in; `role` is the caller's
 * in it. In an archived one nobody works, not even its owner.
 */
export type RequestScope = {
  tz: string;
  workspace: RequestWorkspace | null;
  role: UserRole | null;
  archived: boolean;
};

export type RequestScopeOptions = {
  /** SQL columns owned by core, added to the one authentication lookup query. */
  scopeSql?: (
    userId: SQLWrapper,
    /** The workspace a key is for; without one it is the one the request names. */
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
  return { tz, workspace: null, role: null, archived: false };
}
