import type { UserRole } from "@taskboard/client";
import { canManageAccount, canManageMember } from "@taskboard/core/browser";

export type PersonRole = UserRole;

export type PersonLike = {
  id: string;
  username: string;
  email: string;
  /** The role that counts where the list is: in the workspace, or on the server. */
  role: PersonRole;
  disabled: boolean;
};

export type PeopleFilter = "all" | "active" | "off";

/** Active people first by role (owner, admins, members, each A-Z), then turned-off people A-Z. */
export function sortPeople<T extends PersonLike>(users: readonly T[]): T[] {
  return [...users].sort((a, b) => {
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
    if (!a.disabled) {
      if (canManageAccount(a.role, b.role)) return -1;
      if (canManageAccount(b.role, a.role)) return 1;
    }
    return a.username.localeCompare(b.username);
  });
}

export function peopleCounts(users: readonly PersonLike[]): {
  total: number;
  active: number;
  off: number;
} {
  const active = users.filter((user) => !user.disabled).length;
  return { total: users.length, active, off: users.length - active };
}

export function filterPeople<T extends PersonLike>(
  users: readonly T[],
  opts: { search: string; filter: PeopleFilter },
): T[] {
  const query = opts.search.trim().toLowerCase();
  return users.filter((user) => {
    if (opts.filter === "active" && user.disabled) return false;
    if (opts.filter === "off" && !user.disabled) return false;
    if (!query) return true;
    return user.username.toLowerCase().includes(query) || user.email.toLowerCase().includes(query);
  });
}

export type MemberActions = {
  role: boolean;
  handOver: boolean;
  keys: boolean;
  remove: boolean;
  /** Whether the person's account is also theirs to manage, on the server. */
  account: boolean;
};

type MemberTarget = { id: string; role: UserRole; disabled: boolean; serverRole?: UserRole };

/**
 * What somebody can do about a member of their workspace; null when the row has no menu. Only the roles in
 * the workspace count, except for the way to the person's account, which goes by those on the server.
 */
export function memberActions(
  actor: { id: string; role: UserRole | null; serverRole: UserRole | null },
  target: MemberTarget,
): MemberActions | null {
  if (actor.id === target.id || !canManageMember(actor.role, target.role)) return null;
  return {
    role: actor.role === "owner",
    handOver: actor.role === "owner" && !target.disabled,
    keys: true,
    remove: true,
    account: canManageAccount(actor.serverRole, target.serverRole ?? null),
  };
}

export type AccountActions = {
  role: boolean;
  resetLinkDisabledReason: string | null;
  turnOff: boolean;
};

/** What somebody can do about an account on the server; null when the row has no menu. */
export function accountActions(
  actor: { id: string; serverRole: UserRole | null },
  target: { id: string; serverRole: UserRole; disabled: boolean },
): AccountActions | null {
  if (actor.id === target.id || !canManageAccount(actor.serverRole, target.serverRole)) return null;
  return {
    role: actor.serverRole === "owner",
    resetLinkDisabledReason: target.disabled ? "Turn on first" : null,
    turnOff: !target.disabled,
  };
}

/** One line about what somebody cannot do on the Members page, or null when they can do everything. */
export function memberScope(role: UserRole | null, serverRole: UserRole | null): string | null {
  const lines = [
    ...(role === "admin" ? ["You can manage members. Only the workspace owner can manage admins."] : []),
    ...(canManageAccount(serverRole, "member")
      ? []
      : ["Passwords and accounts are managed by a server admin."]),
  ];
  return lines.length ? lines.join(" ") : null;
}

/** The roles somebody may give: only an owner names admins, on the server as in a workspace. */
export const canPickAdmin = (role: UserRole | null): boolean => canManageMember(role, "admin");

/** What turning an account off means for the workspaces it owns. */
export function ownedWorkspacesText(names: readonly string[]): string | null {
  const [first] = names;
  if (first === undefined) return null;
  return names.length === 1
    ? `They own ${first}. You can choose a new owner in Workspaces.`
    : `They own ${names.length} workspaces. You can choose new owners in Workspaces.`;
}

export function roleLabel(role: PersonRole): string {
  return role === "owner" ? "Owner" : role === "admin" ? "Admin" : "Member";
}

export function formatLinkExpiry(expiresAt: string, now: Date = new Date()): string {
  const ms = Date.parse(expiresAt) - now.getTime();
  if (!Number.isFinite(ms)) return "Expired";
  const days = Math.max(1, Math.ceil(ms / 86_400_000));
  return `Expires in ${days} ${days === 1 ? "day" : "days"}`;
}

export function linkIsOpen(
  link: { expiresAt: string; usedAt: string | null; revokedAt: string | null },
  now: Date = new Date(),
): boolean {
  return !link.usedAt && !link.revokedAt && Date.parse(link.expiresAt) > now.getTime();
}

export function activeKeyCount(
  tokens: ReadonlyArray<{ userId: string; revokedAt: string | null }>,
  userId: string,
): number {
  return tokens.filter((token) => token.userId === userId && token.revokedAt === null).length;
}
