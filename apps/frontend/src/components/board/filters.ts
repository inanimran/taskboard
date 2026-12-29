import type { BoardCardsQuery, BoardProperty, Task } from "@taskboard/client";
import { PROPERTY_TEXT_MAX } from "@taskboard/core/browser";
import { addDays, type DueOptions, dueDay, dueState, isDateString, safeTimezone } from "../../lib/date";
import type { BoardFilters, BoardSearch, BoardSort, BoardView, PropertyFilterOp, SortDir } from "./search";

/** End of the current week (Sunday) as a day key; "this week" runs from today to then. */
function endOfWeekKey(today: string): string {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, weekday === 0 ? 0 : 7 - weekday);
}

/**
 * The part of the board filters `/boards/:id/cards` runs on the server. Due presets become an
 * inclusive `dueFrom`/`dueTo` day range in the workspace zone; `today` is that zone's day key.
 * Text is left out: the board filters its loaded cards itself and only asks the server about notes
 * (see useTextFilter).
 */
export function cardsQueryFor(
  filters: BoardFilters & Partial<Pick<BoardSearch, "view" | "sortProp" | "sortDir">>,
  today: string,
  view?: BoardView,
  sort?: { prop: string; dir: SortDir } | null,
): BoardCardsQuery {
  const query: BoardCardsQuery = { status: filters.status };
  const [onlyPriority] = filters.priorities;
  if (filters.priorities.length === 1 && onlyPriority) query.priority = onlyPriority;
  if (filters.labelIds.length) query.labelId = [...filters.labelIds].sort();
  if (filters.assigneeIds.length) query.assigneeId = [...filters.assigneeIds].sort();
  if (filters.due === "overdue") query.dueTo = today;
  else if (filters.due === "today") {
    query.dueFrom = today;
    query.dueTo = today;
  } else if (filters.due === "week") {
    // Overdue work counts as due this week, so the filter answers "what do I owe by Sunday".
    query.dueTo = endOfWeekKey(today);
  }
  if (filters.waiting === "waiting") query.waiting = true;
  else if (filters.waiting === "ready") query.waiting = false;
  if (filters.needsYou) query.needsYou = true;
  if (filters.prop) {
    query.property = filters.prop;
    query.propertyOp = filters.propOp;
    if (filters.propOp === "equals") query.propertyValue = filters.propVal;
  }
  const resolvedView = view ?? filters.view ?? "board";
  const sortProp = sort === undefined ? filters.sortProp : sort?.prop;
  const sortDir = sort === undefined ? (filters.sortDir ?? "asc") : (sort?.dir ?? "asc");
  if (resolvedView === "list" && sortProp) {
    query.sortByProperty = sortProp;
    query.sortDir = sortDir;
  }
  return query;
}

// ---------------------------------------------------------------------------
// Property values: filtering and sorting on cached cards
// ---------------------------------------------------------------------------

function hasPropertyValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function findOption(property: Pick<BoardProperty, "options">, raw: string) {
  const needle = raw.trim();
  const lower = needle.toLowerCase();
  return (
    property.options.find((option) => option.id === raw) ??
    property.options.find((option) => option.name === needle) ??
    property.options.find((option) => option.name.toLowerCase() === lower)
  );
}

/** The stored value a query-string equals filter is looking for. */
function equalsTarget(
  property: Pick<BoardProperty, "type" | "options">,
  raw: string,
): string | number | boolean | null {
  switch (property.type) {
    case "text":
    case "url":
    case "date": {
      const text = raw.trim();
      return text || null;
    }
    case "number": {
      if (!raw.trim()) return null;
      const value = Number(raw);
      return Number.isFinite(value) ? value : null;
    }
    case "checkbox":
      if (raw === "true" || raw === "1") return true;
      if (raw === "false" || raw === "0") return false;
      return null;
    case "select":
    case "multi_select":
      return findOption(property, raw)?.id ?? null;
    default:
      return null;
  }
}

/** Whether a URL property filter's value is one the server accepts for that property and op. */
export function isValidPropertyFilterValue(
  property: Pick<BoardProperty, "type" | "options">,
  op: PropertyFilterOp,
  value: string,
): boolean {
  if (op !== "equals") return true;
  const raw = value.trim();
  if (!raw) return false;
  switch (property.type) {
    case "number":
      return Number.isFinite(Number(raw));
    case "url":
      if (/\s/.test(raw)) return false;
      try {
        const parsed = new URL(raw);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    case "date":
      return isDateString(raw);
    case "checkbox":
      return raw === "true" || raw === "1" || raw === "false" || raw === "0";
    case "select":
    case "multi_select":
      return Boolean(findOption(property, raw));
    case "text":
      return raw.length <= PROPERTY_TEXT_MAX;
    default:
      return false;
  }
}

/**
 * The filters and sort to ask the server for, which refuses a property it doesn't know. `drop` takes what
 * can't work any more out of the URL. Until the board's `properties` are known everything stays as it is.
 */
export function usableSearch(
  filters: BoardFilters,
  sort: BoardSort | null,
  properties: readonly BoardProperty[] | undefined,
): { filters: BoardFilters; sort: BoardSort | null; drop: Partial<BoardSearch> | null } {
  if (!properties) return { filters, sort, drop: null };
  const property = properties.find(({ id }) => id === filters.prop);
  const filterWorks =
    filters.prop === null ||
    Boolean(property && isValidPropertyFilterValue(property, filters.propOp, filters.propVal));
  const sortWorks = sort === null || properties.some(({ id }) => id === sort.prop);
  const noFilter = { prop: null, propOp: "equals", propVal: "" } as const;
  const drop: Partial<BoardSearch> = {
    ...(filterWorks ? {} : noFilter),
    ...(sortWorks ? {} : { sortProp: null, sortDir: "asc" }),
  };
  return {
    filters: filterWorks ? filters : { ...filters, ...noFilter },
    sort: sortWorks ? sort : null,
    drop: filterWorks && sortWorks ? null : drop,
  };
}

/** Whether a task's stored value matches a property filter, like the server's filter does. */
export function matchesPropertyFilter(
  task: Pick<Task, "properties">,
  property: Pick<BoardProperty, "id" | "type" | "options">,
  op: PropertyFilterOp,
  value: string,
): boolean {
  const stored = task.properties?.[property.id];
  const set = hasPropertyValue(stored);
  if (op === "is_empty") return !set;
  if (op === "is_not_empty") return set;
  if (!set) return false;
  const target = equalsTarget(property, value);
  if (target === null) return false;
  if (property.type === "multi_select") {
    return Array.isArray(stored) && stored.includes(target);
  }
  if (property.type === "number") return stored === target;
  if (property.type === "checkbox") return stored === target;
  if (property.type === "text" || property.type === "url" || property.type === "date") {
    return typeof stored === "string" && stored.trim() === target;
  }
  return stored === target;
}

type SortKey = { empty: true } | { empty: false; value: string | number };

function propertySortKey(property: Pick<BoardProperty, "type" | "options">, stored: unknown): SortKey {
  if (!hasPropertyValue(stored)) return { empty: true };
  switch (property.type) {
    case "number":
      return typeof stored === "number" && Number.isFinite(stored)
        ? { empty: false, value: stored }
        : { empty: true };
    case "checkbox":
      return typeof stored === "boolean" ? { empty: false, value: stored ? 1 : 0 } : { empty: true };
    case "select": {
      const option = typeof stored === "string" ? findOption(property, stored) : undefined;
      return option ? { empty: false, value: option.name } : { empty: true };
    }
    case "multi_select": {
      if (!Array.isArray(stored)) return { empty: true };
      const ids = stored.filter((item): item is string => typeof item === "string");
      const names = property.options.filter((option) => ids.includes(option.id)).map((option) => option.name);
      return names.length ? { empty: false, value: names.join(", ") } : { empty: true };
    }
    case "text":
    case "url":
    case "date":
      return typeof stored === "string" ? { empty: false, value: stored.trim() } : { empty: true };
    default:
      return { empty: true };
  }
}

function compareSortKeys(a: SortKey, b: SortKey, dir: SortDir): number {
  // Empty values sort last in either direction, as on the server.
  if (a.empty || b.empty) return a.empty && b.empty ? 0 : a.empty ? 1 : -1;
  let order: number;
  if (typeof a.value === "number" && typeof b.value === "number") order = a.value - b.value;
  else {
    const left = String(a.value);
    const right = String(b.value);
    order = left < right ? -1 : left > right ? 1 : 0;
  }
  return dir === "desc" ? -order : order;
}

const compareText = (a: string | null | undefined, b: string | null | undefined) => {
  const left = a ?? "";
  const right = b ?? "";
  return left < right ? -1 : left > right ? 1 : 0;
};

/**
 * Sorts a list of tasks by a property the way the board cards query does: empty values last, ties
 * in stored position order. `valueOf` lets an optimistic client view keep a row from moving while
 * its cell is still open.
 */
export function sortTasksByProperty(
  tasks: readonly Task[],
  property: Pick<BoardProperty, "id" | "type" | "options">,
  dir: SortDir,
  opts: { getValue?: (task: Task) => unknown } = {},
): Task[] {
  const rawOf = opts.getValue ?? ((task: Task) => task.properties?.[property.id]);
  const keyed = tasks.map((task) => ({
    task,
    key: propertySortKey(property, rawOf(task)),
  }));
  keyed.sort((a, b) => {
    const byProperty = compareSortKeys(a.key, b.key, dir);
    if (byProperty !== 0) return byProperty;
    const byPosition = a.task.position - b.task.position;
    if (byPosition !== 0) return byPosition;
    const byCreated = compareText(a.task.createdAt, b.task.createdAt);
    if (byCreated !== 0) return byCreated;
    return compareText(a.task.id, b.task.id);
  });
  return keyed.map((entry) => entry.task);
}

/** How a card passes the filters: by what it shows, or only because its notes contain the text. */
export type CardMatch = "direct" | "notes" | null;
export type CardFilter = (task: Task) => CardMatch;

/** True when every word of `text` appears in the title, identifier, a label name or the assignee. */
export function matchesText(
  task: Pick<Task, "title" | "identifier" | "labels"> & { assignee?: { username: string } | null },
  text: string,
): boolean {
  const haystack = [
    task.title ?? "",
    task.identifier,
    ...task.labels.map((l) => l.name),
    task.assignee?.username ?? "",
  ]
    .join("\n")
    .toLowerCase();
  return text
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

/**
 * Whether the notes matches for `searched` still say something about `text`: one contains the other,
 * as while typing or deleting. Keeping them until the next answer avoids cards blinking out and in.
 */
export function isRelatedSearch(searched: string, text: string): boolean {
  const a = searched.trim().toLowerCase();
  const b = text.trim().toLowerCase();
  return a !== "" && b !== "" && (a.includes(b) || b.includes(a));
}

/**
 * What the server doesn't filter, applied to the cards it returns; null when nothing is left to do.
 * - the text, with `notesIds` holding the tasks the server found by their notes,
 * - several priorities at once (the endpoint takes one),
 * - "no due date",
 * - "overdue" down to the minute: the server returns everything due up to today, and tasks due later
 *   today drop out until their time passes.
 */
export function clientCardFilter(
  filters: BoardFilters,
  dueOpts: DueOptions,
  notesIds: ReadonlySet<string>,
  properties?: readonly BoardProperty[],
): CardFilter | null {
  const text = filters.q.trim();
  const priorities = filters.priorities.length > 1 ? filters.priorities : null;
  const due = filters.due === "none" || filters.due === "overdue" ? filters.due : null;
  const property = filters.prop ? (properties?.find((item) => item.id === filters.prop) ?? null) : null;
  if (!text && !priorities && !due && !property) return null;
  const tz = safeTimezone(dueOpts.tz);
  return (task) => {
    if (priorities && !priorities.includes(task.priority)) return null;
    if (due === "none" && dueDay(task.dueAt, tz) !== null) return null;
    if (due === "overdue" && dueState(task.dueAt, dueOpts) !== "overdue") return null;
    if (property && !matchesPropertyFilter(task, property, filters.propOp, filters.propVal)) return null;
    if (!text || matchesText(task, text)) return "direct";
    return notesIds.has(task.id) ? "notes" : null;
  };
}

/** The cards that pass, with notes-only matches last so they never push down a card already shown. */
export function filterCards(tasks: Task[], filter: CardFilter | null): Task[] {
  if (!filter) return tasks;
  const direct: Task[] = [];
  const notes: Task[] = [];
  for (const task of tasks) {
    const match = filter(task);
    if (match) (match === "direct" ? direct : notes).push(task);
  }
  return notes.length ? [...direct, ...notes] : direct;
}
