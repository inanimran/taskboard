import type { BoardProperty, Label, UserListItem } from "@taskboard/client";
import {
  CalendarDays,
  CircleDot,
  CircleQuestionMark,
  Flag,
  Link2,
  type LucideIcon,
  SlidersHorizontal,
  Tag,
  User,
} from "lucide-react";
import {
  type BoardFilters,
  type DueFilter,
  PRIORITIES,
  type Priority,
  type StatusFilter,
  type WaitingFilter,
} from "./search";

const PRIORITY_LABEL: Record<Priority, string> = {
  high: "High",
  normal: "Normal",
  low: "Low",
  none: "No priority",
};
const DUE_LABEL: Record<DueFilter, string> = {
  overdue: "Overdue",
  today: "Today",
  week: "This week",
  none: "No due date",
};
const STATUS_LABEL: Record<StatusFilter, string> = { open: "Open", done: "Done", all: "Open and done" };
const WAITING_LABEL: Record<WaitingFilter, string> = { waiting: "Waiting", ready: "Ready" };

export type FilterOption = {
  key: string;
  label: string;
  checked: boolean;
  /** What picking the option changes: it switches itself on or off. */
  patch: Partial<BoardFilters>;
  /** Colour dot in front of the label; null is the neutral dot. */
  color?: string | null;
  /** A person shown with an initials avatar instead of a colour dot. */
  user?: { id: string; username: string; disabled?: boolean; removed?: boolean } | null;
  /** The dashed person outline for the Unassigned option. */
  unassigned?: boolean;
};

export type FilterDef = {
  key: "assignee" | "priority" | "labels" | "due" | "status" | "property" | "waiting" | "needsYou";
  label: string;
  /** What its chip is called when that differs: a property filter goes by the property's name. */
  chipName?: string;
  icon: LucideIcon;
  /** The chosen values in words; empty when nothing is chosen. */
  value: string;
  active: boolean;
  /** Turns the filter off. */
  cleared: Partial<BoardFilters>;
  /** Several options can be on, so the menu stays open while picking. */
  multiple?: boolean;
  /** A plain on/off filter: its row switches it instead of opening a menu. */
  toggle?: Partial<BoardFilters>;
  options: FilterOption[];
  emptyText?: string;
  /** Many people: the submenu gets its own search field. */
  searchable?: boolean;
};

const toggled = <T>(list: readonly T[], value: T): T[] =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

function propertyValueText(property: BoardProperty, filters: BoardFilters): string {
  if (filters.propOp === "is_empty") return "Empty";
  if (filters.propOp === "is_not_empty") return "Not empty";
  if (property.type === "select" || property.type === "multi_select") {
    return property.options.find((option) => option.id === filters.propVal)?.name ?? filters.propVal;
  }
  if (property.type === "checkbox") return filters.propVal === "true" ? "Checked" : "Unchecked";
  return filters.propVal;
}

/**
 * Every filter the board offers right now, with its options and the words for its chip. Filters that
 * could not match anything (no properties, no dependencies, no open question) are left out.
 */
export function boardFilterDefs({
  filters,
  labels,
  properties,
  hasDependencies,
  hasQuestions,
  multiUser = false,
  users = [],
  me = null,
  boardAssigneeIds = [],
}: {
  filters: BoardFilters;
  labels: readonly Label[];
  properties: readonly BoardProperty[];
  hasDependencies: boolean;
  hasQuestions: boolean;
  multiUser?: boolean;
  users?: readonly UserListItem[];
  me?: { id: string; username: string } | null;
  boardAssigneeIds?: readonly string[];
}): FilterDef[] {
  const assigneeName = (id: string) => {
    if (id === "me") return "Me";
    if (id === "unassigned") return "Unassigned";
    return users.find((user) => user.id === id)?.username ?? id;
  };
  const defs: FilterDef[] = [];
  if (multiUser || filters.assigneeIds.length > 0) {
    const enabled = users
      .filter((user) => !user.disabled && user.id !== me?.id)
      .sort((a, b) => a.username.localeCompare(b.username));
    const shownDisabled = users
      .filter(
        (user) =>
          user.disabled &&
          user.id !== me?.id &&
          (boardAssigneeIds.includes(user.id) || filters.assigneeIds.includes(user.id)),
      )
      .sort((a, b) => a.username.localeCompare(b.username));
    const toggle = (id: string) => ({
      assigneeIds: filters.assigneeIds.includes(id)
        ? filters.assigneeIds.filter((item) => item !== id)
        : [...filters.assigneeIds, id],
    });
    const options: FilterOption[] = [];
    if (me) {
      options.push({
        key: "me",
        label: "Me",
        user: me,
        checked: filters.assigneeIds.includes("me"),
        patch: toggle("me"),
      });
    }
    options.push({
      key: "unassigned",
      label: "Unassigned",
      unassigned: true,
      checked: filters.assigneeIds.includes("unassigned"),
      patch: toggle("unassigned"),
    });
    for (const user of enabled) {
      options.push({
        key: user.id,
        label: user.username,
        user: { id: user.id, username: user.username, disabled: false },
        checked: filters.assigneeIds.includes(user.id),
        patch: toggle(user.id),
      });
    }
    for (const user of shownDisabled) {
      options.push({
        key: user.id,
        label: user.username,
        user: { id: user.id, username: user.username, disabled: true, removed: "former" in user },
        checked: filters.assigneeIds.includes(user.id),
        patch: toggle(user.id),
      });
    }
    defs.push({
      key: "assignee",
      label: "Assignee",
      icon: User,
      value: filters.assigneeIds.map(assigneeName).join(", "),
      active: filters.assigneeIds.length > 0,
      cleared: { assigneeIds: [] },
      multiple: true,
      options,
      searchable: users.length > 10,
    });
  }
  defs.push(
    {
      key: "priority",
      label: "Priority",
      icon: Flag,
      value: PRIORITIES.filter((p) => filters.priorities.includes(p))
        .map((p) => PRIORITY_LABEL[p])
        .join(", "),
      active: filters.priorities.length > 0,
      cleared: { priorities: [] },
      multiple: true,
      options: PRIORITIES.map((p) => ({
        key: p,
        label: PRIORITY_LABEL[p],
        checked: filters.priorities.includes(p),
        patch: { priorities: toggled(filters.priorities, p) },
      })),
    },
    {
      key: "labels",
      label: "Labels",
      icon: Tag,
      value: labels
        .filter((l) => filters.labelIds.includes(l.id))
        .map((l) => l.name)
        .join(", "),
      active: filters.labelIds.length > 0,
      cleared: { labelIds: [] },
      multiple: true,
      emptyText: "No labels yet",
      options: labels.map((l) => ({
        key: l.id,
        label: l.name,
        color: l.color,
        checked: filters.labelIds.includes(l.id),
        patch: { labelIds: toggled(filters.labelIds, l.id) },
      })),
    },
    {
      key: "due",
      label: "Due",
      icon: CalendarDays,
      value: filters.due ? DUE_LABEL[filters.due] : "",
      active: Boolean(filters.due),
      cleared: { due: null },
      options: (Object.keys(DUE_LABEL) as DueFilter[]).map((due) => ({
        key: due,
        label: DUE_LABEL[due],
        checked: filters.due === due,
        patch: { due: filters.due === due ? null : due },
      })),
    },
    {
      key: "status",
      label: "Status",
      icon: CircleDot,
      value: STATUS_LABEL[filters.status],
      active: filters.status !== "open",
      cleared: { status: "open" },
      options: (Object.keys(STATUS_LABEL) as StatusFilter[]).map((status) => ({
        key: status,
        label: STATUS_LABEL[status],
        checked: filters.status === status,
        patch: { status },
      })),
    },
  );
  if (properties.length > 0) {
    const property = properties.find((item) => item.id === filters.prop);
    defs.push({
      key: "property",
      label: "Properties",
      ...(property ? { chipName: property.name } : {}),
      icon: SlidersHorizontal,
      value: property ? propertyValueText(property, filters) : "",
      active: Boolean(property),
      cleared: { prop: null, propOp: "equals", propVal: "" },
      options: [],
    });
  }
  if (hasDependencies || filters.waiting) {
    defs.push({
      key: "waiting",
      label: "Dependencies",
      icon: Link2,
      value: filters.waiting ? WAITING_LABEL[filters.waiting] : "",
      active: Boolean(filters.waiting),
      cleared: { waiting: null },
      options: (Object.keys(WAITING_LABEL) as WaitingFilter[]).map((waiting) => ({
        key: waiting,
        label: WAITING_LABEL[waiting],
        checked: filters.waiting === waiting,
        patch: { waiting: filters.waiting === waiting ? null : waiting },
      })),
    });
  }
  if (hasQuestions || filters.needsYou) {
    defs.push({
      key: "needsYou",
      label: "Needs you",
      icon: CircleQuestionMark,
      value: "",
      active: filters.needsYou,
      cleared: { needsYou: false },
      toggle: { needsYou: !filters.needsYou },
      options: [],
    });
  }
  return defs;
}
