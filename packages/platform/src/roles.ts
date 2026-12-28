import type { UserRole } from "@taskboard/database/schema";

export type { UserRole };

const ALL_ROLES: readonly UserRole[] = ["owner", "admin", "member"];

/** Higher ranks can manage lower ones. */
export const ROLE_RANK: Record<UserRole, number> = { owner: 3, admin: 2, member: 1 };

export function isDemotion(from: UserRole, to: UserRole): boolean {
  return ROLE_RANK[to] < ROLE_RANK[from];
}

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

/** Roles that may manage an account with `targetRole`, in role order. */
export function rolesManaging(targetRole: UserRole | null): UserRole[] {
  return ALL_ROLES.filter((role) => canManageAccount(role, targetRole));
}

/** Roles whose accounts `actorRole` may manage, in role order. */
export function manageableRoles(actorRole: UserRole | null): UserRole[] {
  return ALL_ROLES.filter((role) => canManageAccount(actorRole, role));
}
