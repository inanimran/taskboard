import type { UserRole } from "@taskboard/database/schema";

export type { UserRole };

const ALL_ROLES: readonly UserRole[] = ["owner", "admin", "member"];

/** Higher ranks can manage lower ones. */
export const ROLE_RANK: Record<UserRole, number> = { owner: 3, admin: 2, member: 1 };

export function isDemotion(from: UserRole, to: UserRole): boolean {
  return ROLE_RANK[to] < ROLE_RANK[from];
}

/**
 * On the server: accounts with their server roles, passwords, usernames, emails, reset links and
 * whether they are turned on. Both roles are those on the server. The owner manages admins and
 * members; an admin manages members only.
 */
export function canManageAccount(actorRole: UserRole | null, targetRole: UserRole | null): boolean {
  if (!actorRole || !targetRole) return false;
  if (actorRole === "owner") return targetRole === "admin" || targetRole === "member";
  if (actorRole === "admin") return targetRole === "member";
  return false;
}

/**
 * In a workspace: its people and their roles, links into it, shared settings, deleting comments and
 * removing keys. Both roles are those in that workspace. The same steps as on the server, but the
 * two never mix: a role on the server gives no right in a workspace, and the other way round.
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
