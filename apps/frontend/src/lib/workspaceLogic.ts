import type { Workspace } from "@taskboard/client";

type Named = Pick<Workspace, "id" | "name" | "slug">;

/** From this many on, the switcher has a search field. */
export const SWITCHER_SEARCH_FROM = 8;

/** One letter each of the first two words, or the first two letters of a single one. */
export function workspaceInitials(name: string): string {
  const parts = name.split(/[\s._-]+/).filter((part) => /[\p{L}\p{N}]/u.test(part));
  const letters = (part: string | undefined) =>
    [...(part ?? "")].filter((char) => /[\p{L}\p{N}]/u.test(char));
  const [first, second] = parts;
  if (second) return `${letters(first)[0] ?? ""}${letters(second)[0] ?? ""}`.toUpperCase();
  return letters(first).slice(0, 2).join("").toUpperCase();
}

export function sortWorkspaces<T extends Named>(workspaces: readonly T[]): T[] {
  return [...workspaces].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
}

export function filterWorkspaces<T extends Named>(workspaces: readonly T[], query: string): T[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [...workspaces];
  return workspaces.filter(
    ({ name, slug }) => name.toLowerCase().includes(wanted) || slug.toLowerCase().includes(wanted),
  );
}

/** The ids of workspaces that share their name with another, which then show their address too. */
export function sameNamed(workspaces: readonly Named[]): ReadonlySet<string> {
  const byName = new Map<string, string[]>();
  for (const { id, name } of workspaces) {
    const key = name.trim().toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), id]);
  }
  return new Set([...byName.values()].filter((ids) => ids.length > 1).flat());
}

/**
 * The title of the browser tab. Only somebody in several workspaces needs to read which one a tab shows;
 * everybody else sees the app's name.
 */
export function tabTitle({
  page,
  task,
  workspace,
  appName,
  several,
}: {
  page: string;
  /** The open task: its identifier and title. */
  task?: string | null;
  workspace: string;
  appName: string;
  several: boolean;
}): string {
  if (several) return `${task || page} · ${workspace}`;
  return task || `${page} · ${appName}`;
}

/** The names of what somebody is on the server and here, without calling two equal roles two things. */
export function roleBadges({
  serverRole,
  workspaceRole,
  workspaceName,
  several,
}: {
  serverRole: Workspace["role"];
  workspaceRole: Workspace["role"] | null;
  workspaceName: string | null;
  several: boolean;
}): string[] {
  const label = (role: Workspace["role"]) =>
    role === "owner" ? "Owner" : role === "admin" ? "Admin" : "Member";
  if (!workspaceRole || !workspaceName) {
    return serverRole === "member" ? [] : [`Server ${serverRole}`];
  }
  if (serverRole === "member") return [label(workspaceRole)];
  if (!several && serverRole === workspaceRole) return [label(workspaceRole)];
  return [`${label(workspaceRole)} in ${workspaceName}`, `Server ${serverRole}`];
}
