import type { UserRole } from "@taskboard/client";
import { canManageAccount } from "@taskboard/core/browser";

export type PersonRole = UserRole;

export type PersonLike = {
  id: string;
  username: string;
  email: string;
  role: PersonRole;
  disabled: boolean;
  lastActivityAt?: string | null;
};

export type PeopleFilter = "all" | "active" | "off";

export type PersonAction = "edit" | "role" | "password" | "resetLink" | "keys" | "turnOff" | "turnOn";

export type PersonActions = {
  edit: boolean;
  role: boolean;
  password: boolean;
  resetLink: boolean;
  resetLinkDisabledReason: string | null;
  keys: boolean;
  turnOff: boolean;
  turnOn: boolean;
};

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

/** Whether a row gets the menu at all: never yourself, never the owner, and only roles you manage. */
export function canManagePerson(
  actorRole: UserRole | null | undefined,
  actorId: string | null | undefined,
  target: Pick<PersonLike, "id" | "role">,
): boolean {
  if (!actorRole || !actorId || actorId === target.id) return false;
  return canManageAccount(actorRole, target.role);
}

/** Which actions a row's menu shows; null when the row has no menu. */
export function personActions(
  actorRole: UserRole | null | undefined,
  actorId: string | null | undefined,
  target: Pick<PersonLike, "id" | "role" | "disabled">,
): PersonActions | null {
  if (!canManagePerson(actorRole, actorId, target)) return null;
  return {
    edit: true,
    role: canManageAccount(actorRole as UserRole, "admin"),
    password: true,
    resetLink: !target.disabled,
    resetLinkDisabledReason: target.disabled ? "Turn on first" : null,
    keys: true,
    turnOff: !target.disabled,
    turnOn: target.disabled,
  };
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
