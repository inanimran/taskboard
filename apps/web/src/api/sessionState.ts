import type { MeResponse } from "@taskboard/client";
import { isApiError } from "./client";

/**
 * Where the app stands before it can render a signed-in page:
 * - `authenticated`: the server confirmed a user or API token.
 * - `signed-out`: this tab signed out, so the login page is the right destination.
 * - `unauthorized`: the server answered 401, the only answer that should show login.
 * - `unreachable`: the request failed for another reason (offline, restarting, 5xx).
 * - `checking`: no answer yet.
 */
export type SessionState = "authenticated" | "signed-out" | "unauthorized" | "unreachable" | "checking";

export function isUnauthorizedError(error: unknown): boolean {
  return isApiError(error) && error.status === 401;
}

export function isServerUnreachable(error: unknown): boolean {
  return Boolean(error) && !isUnauthorizedError(error);
}

export function classifySession(me: MeResponse | null | undefined, error: unknown): SessionState {
  if (me && (me.user || me.token)) return "authenticated";
  if (me === null || (me && !me.user && !me.token)) return "signed-out";
  if (isUnauthorizedError(error)) return "unauthorized";
  if (error) return "unreachable";
  return "checking";
}
