import type { BoardProperty, Label } from "@taskboard/client";
import {
  CalendarDays,
  CircleDot,
  CircleQuestionMark,
  Flag,
  Link2,
  type LucideIcon,
  SlidersHorizontal,
  Tag,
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
};

export type FilterDef = {
  key: "priority" | "labels" | "due" | "status" | "property" | "waiting" | "needsYou";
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
}: {
  filters: BoardFilters;
  labels: readonly Label[];
  properties: readonly BoardProperty[];
  hasDependencies: boolean;
  hasQuestions: boolean;
}): FilterDef[] {
  const defs: FilterDef[] = [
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
  ];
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
