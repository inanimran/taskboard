import type { UserRole } from "@taskboard/client";
import { canManageAccount, canManageMember } from "@taskboard/core/browser";

export type SettingsSection =
  | "account"
  | "preferences"
  | "keys"
  | "archived"
  | "general"
  | "members"
  | "server-accounts"
  | "server-workspaces";

export type SettingsGroups = {
  personal: SettingsSection[];
  workspace: SettingsSection[];
  server: SettingsSection[];
};

/** Who asks: their role on the server and, inside a workspace, their role there. */
export type Roles = { server: UserRole | null; workspace: UserRole | null };

/** The settings somebody can open. The workspace's follow their role in it, the server's the one there. */
export function settingsSections(roles: Roles): SettingsGroups {
  return {
    personal: roles.workspace ? ["account", "preferences", "keys"] : ["account", "preferences"],
    workspace: canManageMember(roles.workspace, "member") ? ["general", "members"] : [],
    server: canManageAccount(roles.server, "member") ? ["server-accounts", "server-workspaces"] : [],
  };
}

export function canOpenSection(section: SettingsSection, roles: Roles): boolean {
  if (section === "archived") return roles.workspace !== null;
  const { personal, workspace, server } = settingsSections(roles);
  return [...personal, ...workspace, ...server].includes(section);
}

/** Members find archived boards through one quiet settings link, only when any exist. */
export function showsMemberArchivedLink(role: UserRole | null, archivedCount: number): boolean {
  return role !== null && !canManageMember(role, "member") && archivedCount > 0;
}

const IN_WORKSPACE: Partial<Record<SettingsSection, string>> = {
  "server-accounts": "server/accounts",
  "server-workspaces": "server/workspaces",
};
const OUTSIDE: Partial<Record<SettingsSection, string>> = {
  "server-accounts": "accounts",
  "server-workspaces": "workspaces",
};

/** The address of a section, below a workspace's address or, for somebody in none, on its own. */
export function sectionPath(section: SettingsSection, slug: string | null): string {
  return slug
    ? `/${slug}/settings/${IN_WORKSPACE[section] ?? section}`
    : `/settings/${OUTSIDE[section] ?? section}`;
}

const ALL: readonly SettingsSection[] = [
  "account",
  "preferences",
  "keys",
  "archived",
  "general",
  "members",
  "server-accounts",
  "server-workspaces",
];

export function sectionAt(pathname: string, slug: string | null): SettingsSection | null {
  const path = pathname.replace(/\/+$/, "").toLowerCase();
  return ALL.find((section) => sectionPath(section, slug) === path) ?? null;
}
