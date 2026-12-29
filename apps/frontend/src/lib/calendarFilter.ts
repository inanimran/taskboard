import type { UserListItem } from "@taskboard/client";

/** One value for the calendar's assignee filter: `all`, `mine`, `me`, `unassigned` or a user id. */
export type CalendarAssigneeFilter = string;

/** Every filter's query value for the calendar and task lists; undefined means everyone. */
export function calendarAssigneeQuery(filter: CalendarAssigneeFilter): string | undefined {
  if (!filter || filter === "all") return undefined;
  if (filter === "mine") return "me,unassigned";
  return filter;
}

export type CalendarFilterOption = {
  value: CalendarAssigneeFilter;
  label: string;
  kind: "everyone" | "mine" | "me" | "unassigned" | "person";
  user?: { id: string; username: string; disabled?: boolean; removed?: boolean };
};

/** The filter button's options, without an "Assignee:" prefix: Everyone, Mine & unassigned, Me, Unassigned, people. */
export function calendarAssigneeOptions(
  users: readonly UserListItem[],
  me: { id: string; username: string } | null | undefined,
  current: CalendarAssigneeFilter,
): CalendarFilterOption[] {
  const out: CalendarFilterOption[] = [
    { value: "all", label: "Everyone", kind: "everyone" },
    { value: "mine", label: "Mine & unassigned", kind: "mine" },
  ];
  if (me) out.push({ value: "me", label: "Me", kind: "me", user: { ...me, disabled: false } });
  out.push({ value: "unassigned", label: "Unassigned", kind: "unassigned" });
  const people = users
    .filter((user) => user.id !== me?.id)
    .sort((a, b) => a.username.localeCompare(b.username));
  for (const user of people) {
    if (!user.disabled) {
      out.push({
        value: user.id,
        label: user.username,
        kind: "person",
        user: { id: user.id, username: user.username, disabled: false },
      });
    }
  }
  if (current && !out.some((option) => option.value === current)) {
    const kept = users.find((user) => user.id === current);
    if (kept) {
      out.push({
        value: kept.id,
        label: kept.username,
        kind: "person",
        user: {
          id: kept.id,
          username: kept.username,
          disabled: kept.disabled,
          removed: "former" in kept,
        },
      });
    }
  }
  return out;
}

export function calendarAssigneeLabel(
  filter: CalendarAssigneeFilter,
  users: readonly UserListItem[],
): string {
  if (!filter || filter === "all") return "Everyone";
  if (filter === "mine") return "Mine & unassigned";
  if (filter === "me") return "Me";
  if (filter === "unassigned") return "Unassigned";
  return users.find((user) => user.id === filter)?.username ?? "Everyone";
}
