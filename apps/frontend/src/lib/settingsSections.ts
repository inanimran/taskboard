import type { UserRole } from "@taskboard/client";
import { canManageAccount, canManageMember } from "@taskboard/core/browser";

export type SettingsSection = "account" | "preferences" | "keys" | "general" | "people" | "archived";

/** The settings sections a role can open, split into the two quiet groups. */
export function settingsSections(role: UserRole | null | undefined): {
  personal: SettingsSection[];
  shared: SettingsSection[];
} {
  const personal: SettingsSection[] = ["account", "preferences", "keys"];
  const shared: SettingsSection[] = role && canManageMember(role, "member") ? ["general", "people"] : [];
  return { personal, shared };
}

export function canViewSharedSettings(role: UserRole | null | undefined): boolean {
  return Boolean(role && canManageMember(role, "member"));
}

/** Only the owner may add or invite an admin, checked through the shared role rule. */
export function canPickAdminRole(role: UserRole | null | undefined): boolean {
  return Boolean(role && canManageAccount(role, "admin"));
}

/** Admins see the quiet scope line; owners manage everyone and need no line. */
export function showsAdminScope(role: UserRole | null | undefined): boolean {
  return Boolean(role && canManageAccount(role, "member") && !canManageAccount(role, "admin"));
}

/** Members find archived boards through one quiet settings link, only when any exist. */
export function showsMemberArchivedLink(role: UserRole | null | undefined, archivedCount: number): boolean {
  return !canViewSharedSettings(role) && archivedCount > 0;
}
