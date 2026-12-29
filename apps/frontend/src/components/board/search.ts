import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { Task } from "@taskboard/client";
import { useCallback, useMemo } from "react";
import { useOpenTask } from "../../lib/useOpenTask";

export type BoardView = "board" | "list";
export type DueFilter = "overdue" | "today" | "week" | "none";
export type StatusFilter = "open" | "done" | "all";
export type WaitingFilter = "waiting" | "ready";
export type PropertyFilterOp = "equals" | "is_empty" | "is_not_empty";
export type SortDir = "asc" | "desc";
export type BoardSort = { prop: string; dir: SortDir };
export type Priority = Task["priority"];

export const PRIORITIES: readonly Priority[] = ["high", "normal", "low", "none"];
const DUE_VALUES: readonly DueFilter[] = ["overdue", "today", "week", "none"];
const STATUS_VALUES: readonly StatusFilter[] = ["open", "done", "all"];
const WAITING_VALUES: readonly WaitingFilter[] = ["waiting", "ready"];
const PROPERTY_OPS: readonly PropertyFilterOp[] = ["equals", "is_empty", "is_not_empty"];
const SORT_DIRS: readonly SortDir[] = ["asc", "desc"];

export type BoardFilters = {
  q: string;
  priorities: Priority[];
  labelIds: string[];
  /** "me", "unassigned" or a user id; a task matches any of them. */
  assigneeIds: string[];
  due: DueFilter | null;
  status: StatusFilter;
  /** Tasks with open dependencies ("waiting") or none ("ready"). */
  waiting: WaitingFilter | null;
  /** Only tasks with an open question from an agent. */
  needsYou: boolean;
  /** Property id the cards are filtered by, or null. */
  prop: string | null;
  propOp: PropertyFilterOp;
  propVal: string;
};

export type BoardSearch = BoardFilters & {
  view: BoardView;
  sortProp: string | null;
  sortDir: SortDir;
};

/** The URL keys this page owns. Everything else in the search (like `task`) is left alone. */
type RawBoardSearch = {
  view?: string;
  q?: string;
  priority?: string;
  labels?: string;
  assignee?: string;
  due?: string;
  status?: string;
  waiting?: string;
  needsYou?: boolean;
  prop?: string;
  propOp?: string;
  propVal?: string;
  sortProp?: string;
  sortDir?: string;
};

function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function list(value: unknown): string[] {
  return str(value)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  const text = str(value);
  return (allowed as readonly string[]).includes(text) ? (text as T) : null;
}

export function parseBoardSearch(search: Record<string, unknown>): BoardSearch {
  return {
    view: oneOf(search.view, ["board", "list"] as const) ?? "board",
    q: str(search.q),
    priorities: list(search.priority).filter((p): p is Priority => (PRIORITIES as string[]).includes(p)),
    labelIds: list(search.labels),
    assigneeIds: list(search.assignee),
    due: oneOf(search.due, DUE_VALUES),
    status: oneOf(search.status, STATUS_VALUES) ?? "open",
    waiting: oneOf(search.waiting, WAITING_VALUES),
    needsYou: search.needsYou === true || str(search.needsYou) === "1",
    prop: str(search.prop) || null,
    propOp: oneOf(search.propOp, PROPERTY_OPS) ?? "equals",
    propVal: str(search.propVal),
    sortProp: str(search.sortProp) || null,
    sortDir: oneOf(search.sortDir, SORT_DIRS) ?? "asc",
  };
}

function toRaw(next: BoardSearch): RawBoardSearch {
  return {
    view: next.view === "board" ? undefined : next.view,
    q: next.q.trim() ? next.q : undefined,
    priority: next.priorities.length ? next.priorities.join(",") : undefined,
    labels: next.labelIds.length ? next.labelIds.join(",") : undefined,
    assignee: next.assigneeIds.length ? next.assigneeIds.join(",") : undefined,
    due: next.due ?? undefined,
    status: next.status === "open" ? undefined : next.status,
    waiting: next.waiting ?? undefined,
    needsYou: next.needsYou || undefined,
    prop: next.prop ?? undefined,
    propOp: next.prop && next.propOp !== "equals" ? next.propOp : undefined,
    propVal: next.prop && next.propOp === "equals" && next.propVal ? next.propVal : undefined,
    sortProp: next.sortProp ?? undefined,
    sortDir: next.sortProp ? next.sortDir : undefined,
  };
}

/** Writes a patch into the URL search. Cleared filters leave it, and so does `claimed` from old links. */
export function patchBoardSearch(
  prev: Record<string, unknown>,
  patch: Partial<BoardSearch>,
): Record<string, unknown> {
  const next = { ...prev, claimed: undefined, ...toRaw({ ...parseBoardSearch(prev), ...patch }) };
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
}

export function activeFilterCount(filters: BoardFilters): number {
  return (
    (filters.q.trim() ? 1 : 0) +
    (filters.priorities.length ? 1 : 0) +
    (filters.labelIds.length ? 1 : 0) +
    (filters.assigneeIds.length ? 1 : 0) +
    (filters.due ? 1 : 0) +
    (filters.status !== "open" ? 1 : 0) +
    (filters.waiting ? 1 : 0) +
    (filters.needsYou ? 1 : 0) +
    (filters.prop ? 1 : 0)
  );
}

export const EMPTY_FILTERS: BoardFilters = {
  q: "",
  priorities: [],
  labelIds: [],
  assigneeIds: [],
  due: null,
  status: "open",
  waiting: null,
  needsYou: false,
  prop: null,
  propOp: "equals",
  propVal: "",
};

/** Board view and filter state, read from and written to the URL search. */
export function useBoardSearch() {
  const search = useRouterState({
    select: (s) => parseBoardSearch(s.location.search as Record<string, unknown>),
    structuralSharing: true,
  });
  const navigate = useNavigate();
  const filters: BoardFilters = useMemo(
    () => ({
      q: search.q,
      priorities: search.priorities,
      labelIds: search.labelIds,
      assigneeIds: search.assigneeIds,
      due: search.due,
      status: search.status,
      waiting: search.waiting,
      needsYou: search.needsYou,
      prop: search.prop,
      propOp: search.propOp,
      propVal: search.propVal,
    }),
    [search],
  );
  const sort: BoardSort | null = useMemo(
    () => (search.sortProp ? { prop: search.sortProp, dir: search.sortDir } : null),
    [search],
  );

  const update = useCallback(
    (patch: Partial<BoardSearch>, opts: { replace?: boolean } = {}) => {
      void navigate({
        to: ".",
        search: (prev) => patchBoardSearch(prev, patch),
        replace: opts.replace ?? true,
      });
    },
    [navigate],
  );

  const { openTask } = useOpenTask();

  return { view: search.view, filters, sort, update, openTask };
}
