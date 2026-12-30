import type { Workspace } from "@taskboard/client";
import { currentAccount, onAccountChange, onSignOut } from "../api/client";

/** Which workspace an address means, and where somebody goes who has not said so. */

export const activeWorkspaces = (workspaces: readonly Workspace[] | undefined): Workspace[] =>
  (workspaces ?? []).filter((workspace) => workspace.archivedAt === null);

/** Only the owner can bring one back, so only they see it again. */
export const ownArchivedWorkspaces = (workspaces: readonly Workspace[] | undefined): Workspace[] =>
  (workspaces ?? []).filter((workspace) => workspace.archivedAt !== null && workspace.role === "owner");

export type Place =
  | { kind: "open"; workspace: Workspace }
  /** It got a new address while it was on screen, or this is an old link. */
  | { kind: "moved"; workspace: Workspace }
  /** Its members see that it is archived; nobody else learns that it exists. */
  | { kind: "archived"; workspace: Workspace }
  /** It was on screen until now, and what was typed there may still be unsaved. */
  | { kind: "lost"; workspace: Workspace; reason: "removed" | "archived" }
  /** No such workspace, or not one of theirs: the two look the same. */
  | { kind: "unknown" };

/** `shown` is the workspace this address showed last, if any. */
export function resolvePlace(workspaces: readonly Workspace[], slug: string, shown: Workspace | null): Place {
  const wanted = slug.toLowerCase();
  if (shown?.slug === wanted) {
    const now = workspaces.find((workspace) => workspace.id === shown.id);
    if (!now) return { kind: "lost", workspace: shown, reason: "removed" };
    if (now.archivedAt !== null) return { kind: "lost", workspace: now, reason: "archived" };
    return now.slug === wanted ? { kind: "open", workspace: now } : { kind: "moved", workspace: now };
  }
  const found = workspaces.find((workspace) => workspace.slug === wanted);
  if (!found) {
    const before = workspaces.find((workspace) => workspace.formerSlugs.includes(wanted));
    if (!before) return { kind: "unknown" };
    return { kind: before.archivedAt === null ? "moved" : "archived", workspace: before };
  }
  return { kind: found.archivedAt === null ? "open" : "archived", workspace: found };
}

/** The workspace to open for somebody who named none: the one they used last here, else their first. */
export function startWorkspace(
  workspaces: readonly Workspace[] | undefined,
  lastId: string | null,
): Workspace | null {
  const active = activeWorkspaces(workspaces);
  return active.find((workspace) => workspace.id === lastId) ?? active[0] ?? null;
}

const LAST_WORKSPACE = "taskboard-last-workspace:";

/** The id of the workspace used last; an address may change, and then no longer finds it. */
export function readLastWorkspace(userId: string | undefined): string | null {
  try {
    return userId ? localStorage.getItem(`${LAST_WORKSPACE}${userId}`) : null;
  } catch {
    return null;
  }
}

export function rememberWorkspace(userId: string, workspaceId: string): void {
  try {
    localStorage.setItem(`${LAST_WORKSPACE}${userId}`, workspaceId);
  } catch {
    // Without storage the first workspace opens next time.
  }
}

/** Where somebody works is not for the next person here. */
function forgetWorkspaces(keep: string | null): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(LAST_WORKSPACE) && key !== keep) localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors.
  }
}

onSignOut((deliberate) => {
  if (deliberate) forgetWorkspaces(null);
});
onAccountChange(() => forgetWorkspaces(`${LAST_WORKSPACE}${currentAccount()?.replace(/^user:/, "")}`));

/**
 * A path inside the app to go on to after signing in, or null for anything else. What counts is what a
 * browser makes of it: `/..//evil.example` starts with one slash, and then becomes another site's address.
 */
export function safeNext(next: unknown): string | null {
  if (typeof next !== "string" || !next.startsWith("/")) return null;
  // Browsers read a backslash as a slash and skip some whitespace and control characters.
  if (/[\\\s\p{Cc}]/u.test(next)) return null;
  const origin = "http://here";
  try {
    const url = new URL(next, origin);
    const path = decodeURIComponent(url.pathname);
    if (url.origin !== origin || path === "/" || /\/\/|[\\\s\p{Cc}]/u.test(path)) return null;
    // A slash or dots that were encoded twice or inside a name have no place in an address of this app.
    if (/%(2f|5c|2e)/i.test(`${url.pathname}${path}`)) return null;
    if (/^\/(login|link|api|mcp|healthz|assets)(\/|$)/i.test(path)) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/** The page on screen, to come back to after signing in again. */
export function nextFromHere(): string | undefined {
  const { pathname, search, hash } = window.location;
  return safeNext(`${pathname}${search}${hash}`) ?? undefined;
}

/** The same page of a workspace under its new address. */
export function underNewAddress(path: string, slug: string): string {
  return path.replace(/^\/[^/?#]+/, `/${slug}`);
}
