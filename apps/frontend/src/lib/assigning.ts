import type { TaskAssigneeRef, UserListItem } from "@taskboard/client";

export type PersonRef = { id: string; username: string; disabled?: boolean };

/** Why somebody cannot be given tasks: their account is turned off, or they are not in the workspace now. */
type Off = { disabled?: boolean; removed?: boolean; former?: boolean };

export function offLabel({ disabled, removed, former }: Off): "Removed" | "Turned off" | null {
  if (removed || former) return "Removed";
  return disabled ? "Turned off" : null;
}

/** The same behind a name, as in "maria (turned off)". */
export function offSuffix(user: Off): string {
  const label = offLabel(user);
  return label ? ` (${label.toLowerCase()})` : "";
}

/** One person per task; single-account installs hide all of it. Turned-off accounts still count. */
export function isMultiUser(users: readonly unknown[] | undefined): boolean {
  return (users?.length ?? 0) > 1;
}

/** Initials shown in an avatar: two name parts give one letter each, one part gives its first two. */
export function avatarInitials(username: string): string {
  const parts = username.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return username.slice(0, 2).toUpperCase();
}

/** FNV-1a over the account id, so renaming keeps the same tone. */
export function avatarTone(userId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 8;
}

type ReminderTask = {
  assigneeId?: string | null;
  assignee?: TaskAssigneeRef | null;
  createdByUserId?: string | null;
};

type ReminderMe = { id: string; username: string; role?: string | null };

/**
 * Who a task's reminder goes to: an enabled assignee, else an enabled creator, else the installation
 * owner. Mirrors the server's `reminderRecipientSql`. Null when it can't be told from the cached list.
 */
export function reminderRecipient(
  task: ReminderTask,
  users: readonly UserListItem[],
  me?: ReminderMe | null,
): PersonRef | null {
  const enabled = (id: string | null | undefined): PersonRef | null => {
    if (!id) return null;
    const listed = users.find((user) => user.id === id);
    if (id === me?.id) {
      if (listed?.disabled) return null;
      return { id: me.id, username: me.username };
    }
    if (!listed) return null;
    if (listed.disabled) return null;
    return { id: listed.id, username: listed.username };
  };
  const assigneeId = task.assigneeId ?? task.assignee?.id ?? null;
  if (assigneeId) {
    const assignee = task.assignee?.id === assigneeId ? task.assignee : null;
    if (assignee && !assignee.disabled) {
      const listed = users.find((user) => user.id === assigneeId);
      if (!listed?.disabled) return { id: assignee.id, username: assignee.username };
    }
    const resolved = enabled(assigneeId);
    if (resolved) return resolved;
  }
  const creator = enabled(task.createdByUserId ?? null);
  if (creator) return creator;
  const owner = users.find((user) => "role" in user && user.role === "owner");
  if (owner && !owner.disabled) return { id: owner.id, username: owner.username };
  if (me?.role === "owner") return { id: me.id, username: me.username };
  return null;
}

type QuestionComment = { authorUserId?: string | null };
type QuestionViewer = { id?: string | null; username?: string; role?: string | null } | null | undefined;

/**
 * Who an open question waits for: an enabled assignee, else an enabled author (the agent's owner), else
 * the installation owner. Mirrors the server's `questionRecipientSql`.
 */
export function questionRecipient(
  comment: QuestionComment,
  assignee: TaskAssigneeRef | null | undefined,
  users: readonly UserListItem[],
  me?: QuestionViewer,
): PersonRef | null {
  const enabled = (id: string | null | undefined): PersonRef | null => {
    if (!id) return null;
    const listed = users.find((user) => user.id === id);
    if (id === me?.id) {
      if (listed?.disabled) return null;
      return { id, username: listed?.username ?? me?.username ?? "You" };
    }
    if (!listed || listed.disabled) return null;
    return { id: listed.id, username: listed.username };
  };
  const assigneeId = assignee?.id ?? null;
  if (assigneeId && assignee) {
    if (!assignee.disabled) {
      const listed = users.find((user) => user.id === assigneeId);
      if (!listed?.disabled) return { id: assigneeId, username: assignee.username };
    }
    const resolved = enabled(assigneeId);
    if (resolved) return resolved;
  }
  const author = enabled(comment.authorUserId ?? null);
  if (author) return author;
  const owner = users.find((user) => "role" in user && user.role === "owner");
  if (owner && !owner.disabled) return { id: owner.id, username: owner.username };
  if (me?.role === "owner") return { id: me.id ?? "me", username: me.username ?? "You" };
  return null;
}

/** The sentence under an agent's question, naming the person when it waits for somebody else. */
export function questionWaitsFor(
  comment: QuestionComment,
  assignee: TaskAssigneeRef | null | undefined,
  users: readonly UserListItem[],
  me?: QuestionViewer,
): string {
  const recipient = questionRecipient(comment, assignee, users, me);
  if (!recipient) return "Waits for an answer";
  if (me?.id && recipient.id === me.id) return "Waits for your answer";
  return `Waits for ${recipient.username}`;
}
