import type { UserRole } from "@taskboard/database/schema";

export type { UserRole };

/**
 * Account management: changing roles, passwords, usernames, emails, enabled state and links.
 * Owners manage admins and members; admins manage members only.
 */
export function canManageAccount(actorRole: UserRole | null, targetRole: UserRole | null): boolean {
  if (!actorRole || !targetRole) return false;
  if (actorRole === "owner") return targetRole === "admin" || targetRole === "member";
  if (actorRole === "admin") return targetRole === "member";
  return false;
}

/**
 * Member-level management: default stages, deleting comments and revoking keys. Kept as its own
 * named rule so workspaces can let the two permissions differ later.
 */
export function canManageMember(actorRole: UserRole | null, targetRole: UserRole | null): boolean {
  return canManageAccount(actorRole, targetRole);
}
