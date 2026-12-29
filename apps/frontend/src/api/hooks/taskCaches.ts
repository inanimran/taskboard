import type { Query, QueryClient } from "@tanstack/react-query";
import type {
  Board,
  BoardCards,
  BoardCardsQuery,
  BoardListResult,
  CalendarQuery,
  HomeTaskGroups,
  Settings,
  Task,
  TaskBreadcrumbItem,
  TaskDependencyRef,
  TaskListResult,
  TaskQuery,
  UserListItem,
} from "@taskboard/client";
import { type PersonRef, questionRecipient, reminderRecipient } from "../../lib/assigning";
import { addDays, compareDueAt, dayKey, dueDay, dueState, isDateOnly, safeTimezone } from "../../lib/date";
import { noteMotion } from "../../lib/motion";
import { queryKeys } from "../keys";
import type { Me } from "../me";

/**
 * A task as any cache holds it: full tasks carry `notes`; board cards, Home rows and calendar rows
 * carry `hasNotes` instead and may add view fields such as `boardName` or `day`.
 */
export type CachedTask = Omit<Task, "notes"> & { notes?: string | null; hasNotes?: boolean };

/** What Home and the calendar add to a row. */
type ViewFields = { boardName: string; parentTitle: string | null; day: string; at: string | null };
type TaskView = "cards" | "home" | "calendar" | "subtasks" | "search";
type Mapper = (tasks: CachedTask[], list: string) => CachedTask[];
type HomeGroup = keyof HomeTaskGroups["counts"];

const HOME_GROUPS: readonly HomeGroup[] = ["overdue", "today", "upcoming", "noDate", "doneToday"];

function viewOf(key: readonly unknown[]): TaskView | null {
  if (key[0] === "board") return key[2] === "cards" ? "cards" : null;
  if (key[0] === "task") return key[2] === "subtasks" ? "subtasks" : null;
  if (key[0] === "home" || key[0] === "calendar") return key[0];
  return key[0] === "tasks" ? "search" : null;
}

const listOfStage = (stageId: string | null) => stageId ?? "";

function isTaskObject(value: unknown): value is Task {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && "identifier" in value);
}

export function matchesTask(task: Pick<Task, "id" | "identifier">, idOrKey: string): boolean {
  return task.id === idOrKey || task.identifier.toUpperCase() === idOrKey.toUpperCase();
}

/**
 * Replaces cached data without making it look freshly fetched: a query another client's change made
 * stale must stay stale, or it would show old data until its stale time runs out.
 */
function writeQuery(query: Query, data: unknown): void {
  if (data === query.state.data) return;
  const { isInvalidated, dataUpdatedAt } = query.state;
  query.setData(data, { updatedAt: dataUpdatedAt, manual: true });
  if (isInvalidated) query.invalidate();
}

/** Every task list in one cached view, by name: a stage id, a Home group, or "" for a flat list. */
function listsOf(view: TaskView, data: unknown): Array<[name: string, tasks: CachedTask[]]> {
  if (view === "cards") {
    return (data as BoardCards).columns.map((col) => [listOfStage(col.stageId), col.tasks]);
  }
  if (view === "home") {
    return HOME_GROUPS.map((group) => [group, (data as HomeTaskGroups)[group]]);
  }
  return [["", view === "search" ? (data as TaskListResult).tasks : (data as CachedTask[])]];
}

/** Maps every list of a cached view, keeping untouched parts identical and totals in step. */
function mapLists(view: TaskView, data: unknown, map: Mapper): unknown {
  if (view === "cards") {
    const cards = data as BoardCards;
    let changed = false;
    const columns = cards.columns.map((col) => {
      const tasks = map(col.tasks, listOfStage(col.stageId)) as typeof col.tasks;
      if (tasks === col.tasks) return col;
      changed = true;
      return { ...col, tasks, count: col.count + tasks.length - col.tasks.length };
    });
    return changed ? { ...cards, columns } : data;
  }
  if (view === "home") {
    const home = data as HomeTaskGroups;
    const next = { ...home, counts: { ...home.counts } };
    let changed = false;
    for (const [name, tasks] of listsOf(view, data)) {
      const group = name as HomeGroup;
      const mapped = map(tasks, name);
      if (mapped === tasks) continue;
      changed = true;
      next[group] = mapped as HomeTaskGroups[HomeGroup];
      next.counts[group] += mapped.length - tasks.length;
    }
    return changed ? next : data;
  }
  if (view === "search") {
    const result = data as TaskListResult;
    const tasks = map(result.tasks, "") as Task[];
    return tasks === result.tasks
      ? data
      : { ...result, tasks, total: result.total + tasks.length - result.tasks.length };
  }
  return map(data as CachedTask[], "");
}

type Viewer = Pick<Placing, "me" | "users">;

/** Whether an open task shows the notice that it was assigned to me. */
function isNewToMe(task: CachedTask, { me }: Viewer): boolean {
  if (task.status !== "open" || task.assignmentSeenAt !== null) return false;
  return me ? task.assigneeId === me.id : task.assigneeId !== null;
}

/** A reminder or question that now waits for somebody else leaves Home; one nobody can place stays. */
const staysWithMe = (recipient: PersonRef | null, { me }: Viewer) =>
  !me || !recipient || recipient.id === me.id;

/**
 * Home's reminders, open questions and assignment notices repeat tasks that are also in a group, or
 * in none. They are updated in place and leave when the task or its assignee no longer applies.
 */
function mapHomeAttention(
  home: HomeTaskGroups,
  id: string,
  map: (task: CachedTask) => CachedTask | null,
  viewer: Viewer,
  candidate?: CachedTask,
) {
  const { me, users } = viewer;
  // Data from an older server or cache may not have these lists.
  const { reminders = [], needsYou = [], assignedToYou = [] } = home;
  type Row = HomeTaskGroups["today"][number];
  let remindersChanged = false;
  const nextReminders = reminders.flatMap((t) => {
    if (t.id !== id) return [t];
    const next = map(t) as Row | null;
    const keep = next && staysWithMe(reminderRecipient(next, users, me), viewer) ? next : null;
    if (keep !== t) remindersChanged = true;
    return keep ? [keep] : [];
  });
  let questionsChanged = false;
  const nextQuestions = needsYou.flatMap((q) => {
    if (q.task.id !== id) return [q];
    const task = map(q.task) as Row | null;
    if (!task || !staysWithMe(questionRecipient(q.comment, task.assignee, users, me), viewer)) {
      questionsChanged = true;
      return [];
    }
    if (task !== q.task) questionsChanged = true;
    return [{ ...q, task }];
  });
  let assignedChanged = false;
  let nextAssigned = assignedToYou;
  if (assignedToYou.some((t) => t.id === id)) {
    const mapped = assignedToYou.flatMap((t) => {
      if (t.id !== id) return [t];
      const next = map(t) as Row | null;
      const keep = next && isNewToMe(next, viewer) ? next : null;
      if (keep !== t) assignedChanged = true;
      return keep ? [keep] : [];
    });
    nextAssigned = mapped;
  } else if (candidate && isNewToMe(candidate, viewer)) {
    nextAssigned = [candidate as Row, ...assignedToYou].slice(0, HOME_CAP);
    assignedChanged = true;
  }
  if (!remindersChanged && !questionsChanged && !assignedChanged) return home;
  const counts = { ...home.counts } as HomeTaskGroups["counts"];
  if (assignedChanged) {
    const delta = nextAssigned.length - assignedToYou.length;
    if (delta) counts.assignedToYou = Math.max(0, (counts.assignedToYou ?? 0) + delta);
  }
  return {
    ...home,
    ...(remindersChanged ? { reminders: nextReminders } : {}),
    ...(questionsChanged ? { needsYou: nextQuestions } : {}),
    ...(assignedChanged ? { assignedToYou: nextAssigned as HomeTaskGroups["assignedToYou"] } : {}),
    ...(assignedChanged ? { counts } : {}),
  };
}

/** Home's assignment notice holds at most this many rows. */
const HOME_CAP = 20;

/** Whether cached data looks like what the code below expects under its key. */
function hasKnownShape({ queryKey, state }: Query): boolean {
  if (queryKey[0] === "boards") return Array.isArray(state.data);
  const view = viewOf(queryKey);
  if (!view) return true;
  const data = state.data as Record<string, unknown> | null;
  if (view === "cards") {
    const columns = data?.columns as BoardCards["columns"] | undefined;
    return Array.isArray(columns) && columns.every((column) => Array.isArray(column?.tasks));
  }
  if (view === "home")
    return Boolean(data?.counts) && HOME_GROUPS.every((name) => Array.isArray(data?.[name]));
  return Array.isArray(view === "search" ? data?.tasks : data);
}

const reportedShapes = new WeakSet<Query>();

/**
 * The cached queries with data. One that doesn't fit its key is left out, because it must never stop a
 * save; it is a mistake in the code all the same, so development says so.
 */
const taskQueries = (qc: QueryClient) =>
  qc
    .getQueryCache()
    .getAll()
    .filter((query) => {
      if (query.state.data === undefined) return false;
      if (hasKnownShape(query)) return true;
      if (import.meta.env.DEV && !reportedShapes.has(query)) {
        reportedShapes.add(query);
        console.error("Cached data does not fit its key", query.queryKey);
      }
      return false;
    });

/** A row without the fields its view added, which mean nothing in other views. */
function plainTask(row: CachedTask & Partial<ViewFields>): CachedTask {
  const { boardName: _name, parentTitle: _title, day: _day, at: _at, ...task } = row;
  return task;
}

/** The cached task, preferring entries that include its notes. */
export function findTaskInCaches(qc: QueryClient, idOrKey: string): CachedTask | undefined {
  let card: CachedTask | undefined;
  for (const query of taskQueries(qc)) {
    const { queryKey, state } = query;
    if (queryKey[0] === "task" && queryKey.length === 2) {
      if (isTaskObject(state.data) && matchesTask(state.data, idOrKey)) return state.data;
      continue;
    }
    const view = viewOf(queryKey);
    if (!view || card) continue;
    for (const [, tasks] of listsOf(view, state.data)) {
      card = tasks.find((t) => matchesTask(t, idOrKey));
      if (card) break;
    }
    if (view === "home" && !card) {
      const { reminders = [], needsYou = [], assignedToYou = [] } = state.data as HomeTaskGroups;
      card = [...reminders, ...assignedToYou, ...needsYou.map((q) => q.task)].find((t) =>
        matchesTask(t, idOrKey),
      );
    }
  }
  return card && plainTask(card);
}

/** `entry` updated to `task`, keeping the entry's own shape: view fields stay, cards never gain notes. */
function mergeTask(entry: CachedTask, task: CachedTask): CachedTask {
  const { notes, hasNotes, ...fields } = task;
  const merged: CachedTask = { ...entry, ...fields };
  if ("notes" in entry) {
    if (notes !== undefined) merged.notes = notes;
  } else {
    merged.hasNotes = notes === undefined ? (hasNotes ?? entry.hasNotes) : Boolean(notes?.trim());
  }
  return merged;
}

/** Changes one task wherever it is cached, without moving it between lists. */
export function patchTask(qc: QueryClient, idOrKey: string, patch: (task: CachedTask) => CachedTask): void {
  const placing = placingOf(qc);
  const base = findTaskInCaches(qc, idOrKey);
  const patched = base ? mergeTask(base, patch(base)) : undefined;
  const replace: Mapper = (tasks) => {
    const index = tasks.findIndex((t) => matchesTask(t, idOrKey));
    const entry = tasks[index];
    return entry ? tasks.with(index, mergeTask(entry, patch(entry))) : tasks;
  };
  for (const query of taskQueries(qc)) {
    const { data } = query.state;
    const view = viewOf(query.queryKey);
    if (view === "home") {
      const home = mapLists(view, data, replace) as HomeTaskGroups;
      const id = findTaskInCaches(qc, idOrKey)?.id ?? idOrKey;
      writeQuery(
        query,
        mapHomeAttention(home, id, (t) => mergeTask(t, patch(t)), placing, patched),
      );
    } else if (view) writeQuery(query, mapLists(view, data, replace));
    else if (query.queryKey[0] === "task" && query.queryKey.length === 2) {
      if (isTaskObject(data) && matchesTask(data, idOrKey)) writeQuery(query, mergeTask(data, patch(data)));
    }
  }
}

// ---------------------------------------------------------------------------
// Placement: which lists a task belongs in, mirroring the server's queries
// ---------------------------------------------------------------------------

const textOrder = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").localeCompare(b ?? "");

function compareTasks(view: TaskView, list: string, tz?: string): (a: CachedTask, b: CachedTask) => number {
  if (list === "noDate") return (a, b) => textOrder(b.createdAt, a.createdAt);
  if (list === "doneToday") return (a, b) => textOrder(b.completedAt, a.completedAt) || textOrder(b.id, a.id);
  // Where the server leaves ties in stored order, creation order comes closest.
  const created = (a: CachedTask, b: CachedTask) => textOrder(a.createdAt, b.createdAt);
  if (view === "home") {
    return (a, b) =>
      compareDueAt(a.dueAt, b.dueAt, tz ?? "UTC") || textOrder(a.title, b.title) || created(a, b);
  }
  if (view === "calendar") {
    type Row = CachedTask & Partial<ViewFields>;
    return (a: Row, b: Row) =>
      textOrder(a.day, b.day) || textOrder(a.at, b.at) || textOrder(a.title, b.title) || created(a, b);
  }
  return (a, b) => a.position - b.position || textOrder(a.createdAt, b.createdAt) || textOrder(a.id, b.id);
}

/** Whether a task fits an assignee filter ("me", "unassigned", ids); undefined if "me" is unknown. */
export function matchesAssigneeQuery(
  value: string | string[] | undefined,
  task: Pick<CachedTask, "assigneeId">,
  myUserId: string | undefined,
): boolean | undefined {
  if (value === undefined) return true;
  const wanted = Array.isArray(value) ? value : value.split(",").map((part) => part.trim());
  if (!wanted.length) return true;
  let unknownMe = false;
  const matches = wanted.some((item) => {
    if (item === "unassigned") return task.assigneeId === null;
    if (item === "me") {
      if (!myUserId) {
        unknownMe = true;
        return false;
      }
      return task.assigneeId === myUserId;
    }
    return task.assigneeId === item;
  });
  if (matches) return true;
  return unknownMe ? undefined : false;
}

/** Whether a card belongs in a filtered board view; undefined when only the server can tell. */
export function matchesCardsQuery(
  query: BoardCardsQuery,
  task: CachedTask,
  tz: string | undefined,
  myUserId?: string,
): boolean | undefined {
  if (query.limit !== undefined || query.offset !== undefined) return undefined;
  if (query.property || query.sortByProperty) return undefined;
  if (task.parentTaskId && !query.includeSubtasks) return false;
  if (query.status && query.status !== "all" && task.status !== query.status) return false;
  if (query.priority && task.priority !== query.priority) return false;
  const assigneeMatch = matchesAssigneeQuery(query.assigneeId, task, myUserId);
  if (assigneeMatch !== true) return assigneeMatch;
  if (query.labelId?.length) {
    const wanted = [query.labelId].flat();
    if (!task.labels.some((label) => wanted.includes(label.id))) return false;
  }
  if (query.waiting !== undefined) {
    if (query.waiting !== task.openDependencies > 0) return false;
  }
  if (query.needsYou !== undefined) {
    if (task.needsYou === undefined) return undefined;
    if (query.needsYou !== task.needsYou) return false;
  }
  if (query.dueFrom || query.dueTo) {
    if (!task.dueAt) return false;
    if (!tz) return undefined;
    const day = dueDay(task.dueAt, tz) ?? "";
    if ((query.dueFrom && day < query.dueFrom) || (query.dueTo && day > query.dueTo)) return false;
  }
  // Text also matches notes, which cards don't have.
  if (query.q && !task.title?.toLowerCase().includes(query.q.toLowerCase())) return undefined;
  return true;
}

/** The Home group a task falls in, mirroring the server's day boundaries. */
function homeGroupOf(task: CachedTask, tz: string, myUserId?: string): HomeGroup | null {
  if (myUserId && task.assigneeId !== null && task.assigneeId !== myUserId) return null;
  if (task.status === "done") {
    const day = task.completedAt ? dayKey(new Date(task.completedAt), tz) : null;
    return day === dayKey(new Date(), tz) ? "doneToday" : null;
  }
  if (!task.dueAt) {
    // No date holds undated top-level tasks plus undated subtasks assigned to me.
    if (!task.parentTaskId) return "noDate";
    return myUserId && task.assigneeId === myUserId ? "noDate" : null;
  }
  const state = dueState(task.dueAt, { tz });
  if (state === "overdue" || state === "today") return state;
  return (dueDay(task.dueAt, tz) ?? "") <= addDays(dayKey(new Date(), tz), 7) ? "upcoming" : null;
}

type Placing = {
  tz: string | undefined;
  boards: BoardListResult | undefined;
  me: Me["user"] | undefined;
  myUserId: string | undefined;
  users: UserListItem[];
};

function placingOf(qc: QueryClient): Placing {
  const settings = qc.getQueryData<Settings>(queryKeys.settings);
  const me = qc.getQueryData<Me>(queryKeys.auth)?.user;
  return {
    tz: settings && safeTimezone(settings.personal.timezone),
    boards: qc.getQueryData<BoardListResult>(queryKeys.boards()),
    me,
    myUserId: me?.id,
    users: qc.getQueryData<UserListItem[]>(queryKeys.users) ?? [],
  };
}

/** The list of a cached view a task belongs in: null for none, undefined when it can't be told. */
function targetList(
  qc: QueryClient,
  view: TaskView,
  key: readonly unknown[],
  data: unknown,
  task: CachedTask,
  { tz, boards, myUserId }: Placing,
): string | null | undefined {
  if (view === "search") {
    // Where a task joins such a list only the server knows, but some changes surely take it out.
    const { noDate, assigneeId, status } = (key[1] ?? {}) as TaskQuery;
    if (status && status !== "all" && status !== task.status) return null;
    if (noDate !== undefined && noDate !== !task.dueAt) return null;
    return matchesAssigneeQuery(assigneeId, task, myUserId) === false ? null : undefined;
  }
  if (view === "subtasks") {
    if (!task.parentTaskId) return null;
    if (key[1] === task.parentTaskId) return "";
    const parent = findTaskInCaches(qc, String(key[1]));
    return parent ? (parent.id === task.parentTaskId ? "" : null) : undefined;
  }
  if (view === "cards") {
    if ((data as BoardCards).boardId !== task.boardId) return null;
    const matches = matchesCardsQuery((key[3] ?? {}) as BoardCardsQuery, task, tz, myUserId);
    if (!matches) return matches === undefined ? undefined : null;
    const list = listOfStage(task.stageId);
    return listsOf(view, data).some(([name]) => name === list) ? list : undefined;
  }
  if (!tz || !boards) return undefined;
  // Home and the calendar leave out archived boards, which the boards list doesn't include.
  if (!boards.some((b) => b.id === task.boardId)) return null;
  if (view === "home") return homeGroupOf(task, tz, myUserId);
  const { from, to, assigneeId } = (key[1] ?? {}) as Partial<CalendarQuery>;
  const assigneeMatch = matchesAssigneeQuery(assigneeId, task, myUserId);
  if (assigneeMatch !== true) return assigneeMatch === undefined ? undefined : null;
  const day = dueDay(task.dueAt, tz);
  return day && from && to && day >= from && day <= to ? "" : null;
}

/** The row a view that doesn't hold the task yet starts from. */
function newEntry(qc: QueryClient, view: TaskView, task: CachedTask, { boards }: Placing): CachedTask {
  const { notes, ...card } = task;
  if (view === "subtasks") return { ...task, notes: notes ?? null };
  const entry: CachedTask = { ...card, hasNotes: card.hasNotes ?? Boolean(notes?.trim()) };
  if (view !== "home") return entry;
  const parent = task.parentTaskId ? findTaskInCaches(qc, task.parentTaskId) : undefined;
  return Object.assign(entry, {
    boardName: boards?.find((b) => b.id === task.boardId)?.name ?? "Board",
    parentTitle: parent?.title ?? null,
  });
}

/** Home shows only the newest rows of these groups; `counts` has the true totals. */
const CAPPED_GROUPS: readonly HomeGroup[] = ["noDate", "doneToday"];
const GROUP_CAP = 20;
/** When this few rows are left while the total says there are more, Home fetches the rest. */
const REFILL_BELOW = 10;

/** Moves a task between Home groups' totals; it can count in a capped group without being shown. */
function moveHomeCount(
  before: HomeTaskGroups,
  placed: HomeTaskGroups,
  from: string | null,
  to: string | null,
) {
  if (placed === before && from === to) return placed;
  const counts = { ...before.counts };
  if (from !== to) {
    if (from) counts[from as HomeGroup] -= 1;
    if (to) counts[to as HomeGroup] += 1;
  }
  return { ...placed, counts };
}

/**
 * Writes a task into every cache that shows it: updates it in place, moves it between columns, Home
 * groups and calendar days, and adds or removes it where a filter now does or doesn't match. Views
 * that can't be worked out from the task alone are refetched, unless this is only a prediction.
 * `before` is the task as the caches had it, needed to keep the totals of capped groups right.
 */
export function placeTask(
  qc: QueryClient,
  task: CachedTask,
  { before: previous, predicted }: { before?: CachedTask; predicted?: boolean } = {},
): void {
  const placing = placingOf(qc);
  for (const query of taskQueries(qc)) {
    const { queryKey } = query;
    const { data } = query.state;
    if (queryKey[0] === "task" && queryKey.length === 2) {
      if (isTaskObject(data) && data.id === task.id) writeQuery(query, mergeTask(data, task));
      continue;
    }
    if (queryKey[0] === "task" && queryKey[2] === "breadcrumb") {
      const crumbs = data as TaskBreadcrumbItem[];
      if (!crumbs.some((c) => c.id === task.id)) continue;
      const { id, title, identifier } = task;
      writeQuery(
        query,
        crumbs.map((c) => (c.id === id ? { id, title, identifier } : c)),
      );
      continue;
    }
    const view = viewOf(queryKey);
    if (!view) continue;

    let entry: CachedTask | undefined;
    let from: string | null | undefined;
    for (const [list, tasks] of listsOf(view, data)) {
      const found = tasks.find((t) => t.id === task.id);
      if (!found) continue;
      entry = found;
      from = list;
    }
    const target = targetList(qc, view, queryKey, data, task, placing);
    const next = mergeTask(entry ?? newEntry(qc, view, task, placing), task);
    if (view === "calendar" && task.dueAt && placing.tz) {
      Object.assign(next, {
        day: dueDay(task.dueAt, placing.tz),
        at: isDateOnly(task.dueAt) ? null : task.dueAt,
      });
    }

    const placed = mapLists(view, data, (tasks, list) => {
      const index = tasks.findIndex((t) => t.id === task.id);
      if (target === undefined) return index < 0 ? tasks : tasks.with(index, next);
      if (list !== target) {
        return index < 0 ? tasks : tasks.toSpliced(index, 1);
      }
      const compare = compareTasks(view, list, placing.tz);
      const before = tasks[index - 1];
      const after = tasks[index + 1];
      // A dragged card already sits between its new neighbours; only move it when the order says so.
      if (index >= 0 && !(before && compare(before, next) > 0) && !(after && compare(next, after) > 0)) {
        return tasks.with(index, next);
      }
      const others = index < 0 ? tasks : tasks.toSpliced(index, 1);
      const found = others.findIndex((t) => compare(next, t) < 0);
      const at = found < 0 ? others.length : found;
      const inserted = others.toSpliced(at, 0, next);
      return view === "home" && (CAPPED_GROUPS as readonly string[]).includes(list)
        ? inserted.slice(0, GROUP_CAP)
        : inserted;
    });
    if (view !== "home" || target === undefined) {
      writeQuery(query, placed);
      if ((target === undefined || view === "search") && !predicted) refetchQueries(qc, [query]);
      continue;
    }

    from ??= previous ? targetList(qc, view, queryKey, data, previous, placing) : null;
    const home = moveHomeCount(data as HomeTaskGroups, placed as HomeTaskGroups, from ?? null, target);
    writeQuery(
      query,
      mapHomeAttention(home, task.id, (t) => mergeTask(t, task), placing, task),
    );
    if (!predicted) refillHome(qc, query);
  }
}

/** A capped group that lost a row has room for one only the server knows. */
function refillHome(qc: QueryClient, query: Query): void {
  const home = query.state.data as HomeTaskGroups | undefined;
  if (!home) return;
  const missing = (rows: number) =>
    CAPPED_GROUPS.some((group) => {
      const shown = home[group].length;
      return shown < rows && home.counts[group] > shown;
    });
  // Fetch it now if few rows are left, otherwise when Home is next opened.
  if (missing(REFILL_BELOW)) refetchQueries(qc, [query]);
  else if (missing(GROUP_CAP)) query.invalidate();
}

/** Tasks whose delete is predicted, so other updates don't put their rows back before it settles. */
const deletingTasks = new WeakMap<QueryClient, Set<string>>();

function deletingSet(qc: QueryClient): Set<string> {
  let set = deletingTasks.get(qc);
  if (!set) {
    set = new Set();
    deletingTasks.set(qc, set);
  }
  return set;
}

const isDeleting = (qc: QueryClient, id: string) => deletingTasks.get(qc)?.has(id) ?? false;

/** Takes a deleted task out of every list. */
export function removeTask(
  qc: QueryClient,
  task: CachedTask,
  { predicted = false }: { predicted?: boolean } = {},
): void {
  if (predicted) deletingSet(qc).add(task.id);
  const placing = placingOf(qc);
  for (const query of taskQueries(qc)) {
    const { queryKey } = query;
    const { data } = query.state;
    const view = viewOf(queryKey);
    if (!view) continue;
    let from: string | null | undefined;
    const removed = mapLists(view, data, (tasks, list) => {
      if (!tasks.some((t) => t.id === task.id)) return tasks;
      from = list;
      return tasks.filter((t) => t.id !== task.id);
    });
    if (view !== "home") {
      writeQuery(query, removed);
      continue;
    }
    from ??= targetList(qc, view, queryKey, data, task, placing) ?? null;
    const home = moveHomeCount(data as HomeTaskGroups, removed as HomeTaskGroups, from, null);
    writeQuery(
      query,
      mapHomeAttention(home, task.id, () => null, placing),
    );
    if (!predicted) refillHome(qc, query);
  }
}

/** Drops a cached query now or, when something on screen still reads it, as soon as nothing does. */
function removeWhenUnused(qc: QueryClient, query: Query): void {
  const cache = qc.getQueryCache();
  if (query.getObserversCount() === 0) {
    cache.remove(query);
    return;
  }
  const stop = cache.subscribe((event) => {
    if (event.query !== query) return;
    // Loaded again, so the task was restored in the meantime.
    const loaded = event.type === "updated" && event.action.type === "success" && !event.action.manual;
    if (event.type === "removed" || loaded) stop();
    else if (event.type === "observerRemoved" && query.getObserversCount() === 0) {
      stop();
      cache.remove(query);
    }
  });
}

/**
 * Forgets a deleted task and its subtasks, which are deleted with it: their rows and their own data. With
 * `rowsRemoved`, `removeTask` has already taken the task's own rows.
 */
export function dropDeletedTask(
  qc: QueryClient,
  root: CachedTask,
  { rowsRemoved = false }: { rowsRemoved?: boolean } = {},
): void {
  const deleted = new Map([[root.id, root]]);
  // A map visits entries added on the way, so this reaches subtasks at every depth.
  for (const parentId of deleted.keys()) {
    for (const { queryKey, state } of taskQueries(qc)) {
      const view = viewOf(queryKey);
      const single = queryKey[0] === "task" && queryKey.length === 2 && isTaskObject(state.data);
      const held = view
        ? listsOf(view, state.data).flatMap(([, tasks]) => tasks)
        : single
          ? [state.data as Task]
          : [];
      for (const task of held) {
        if (task.parentTaskId === parentId && !deleted.has(task.id)) deleted.set(task.id, plainTask(task));
      }
    }
  }
  noteMotion(deleted.keys(), "move");
  for (const id of deleted.keys()) deletingTasks.get(qc)?.delete(id);
  for (const task of deleted.values()) {
    adjustUserOpenTasks(qc, task, null);
    if (task !== root || !rowsRemoved) removeTask(qc, task);
  }
  if (rowsRemoved)
    for (const query of taskQueries(qc)) if (query.queryKey[0] === "home") refillHome(qc, query);
  for (const query of qc.getQueryCache().findAll({ queryKey: ["task"] })) {
    const key = String(query.queryKey[1]);
    if ([...deleted.values()].some((task) => matchesTask(task, key))) removeWhenUnused(qc, query);
  }
}

// ---------------------------------------------------------------------------
// Counts that follow from a task change
// ---------------------------------------------------------------------------

/** Adds to the subtask progress of a parent and its ancestors; false when one of them isn't cached. */
export function addProgress(
  qc: QueryClient,
  parentId: string | null,
  delta: { done: number; total: number },
): boolean {
  for (let id = parentId; id; ) {
    const parent = findTaskInCaches(qc, id);
    if (!parent) return false;
    patchTask(qc, parent.id, (t) => ({
      ...t,
      progress: { done: t.progress.done + delta.done, total: t.progress.total + delta.total },
    }));
    id = parent.parentTaskId;
  }
  return true;
}

/** Keeps the admin people list's open-task counts in step after one task changes, came or went. */
export function adjustUserOpenTasks(
  qc: QueryClient,
  before: Pick<CachedTask, "status" | "assigneeId"> | null,
  after: Pick<CachedTask, "status" | "assigneeId"> | null,
): void {
  const delta = new Map<string, number>();
  const add = (task: Pick<CachedTask, "status" | "assigneeId"> | null, amount: number) => {
    if (task?.status !== "open" || !task.assigneeId) return;
    delta.set(task.assigneeId, (delta.get(task.assigneeId) ?? 0) + amount);
  };
  add(before, -1);
  add(after, 1);
  if (delta.size === 0) return;
  const users = qc.getQueryData<UserListItem[]>(queryKeys.users);
  if (!users) return;
  let changed = false;
  const next = users.map((user) => {
    const change = delta.get(user.id) ?? 0;
    if (!change || !("openTasks" in user) || user.openTasks === undefined) return user;
    changed = true;
    return { ...user, openTasks: Math.max(0, user.openTasks + change) };
  });
  if (changed) qc.setQueryData(queryKeys.users, next);
}

/** Updates the open and overdue counts of the boards list for a task that changed, came or went. */
export function adjustBoardCounts(
  qc: QueryClient,
  before: CachedTask | null,
  after: CachedTask | null,
): void {
  const tz = safeTimezone(qc.getQueryData<Settings>(queryKeys.settings)?.personal.timezone);
  const share = (task: CachedTask | null, boardId: string, now: Date) => {
    if (!task || task.boardId !== boardId || task.parentTaskId || task.status !== "open")
      return [0, 0] as const;
    return [1, dueState(task.dueAt, { tz, now }) === "overdue" ? 1 : 0] as const;
  };
  for (const query of taskQueries(qc)) {
    if (query.queryKey[0] !== "boards") continue;
    const boards = query.state.data as BoardListResult;
    let changed = false;
    const next = boards.map((board) => {
      // The old share is what the server counted when it answered, before more tasks became overdue.
      const [openBefore, overdueBefore] = share(before, board.id, new Date(query.state.dataUpdatedAt));
      const [openAfter, overdueAfter] = share(after, board.id, new Date());
      if (openBefore === openAfter && overdueBefore === overdueAfter) return board;
      changed = true;
      return {
        ...board,
        openCount: Math.max(0, board.openCount + openAfter - openBefore),
        overdueCount: Math.max(0, board.overdueCount + overdueAfter - overdueBefore),
      };
    });
    if (changed) writeQuery(query, next);
  }
}

// ---------------------------------------------------------------------------
// Dependency neighbors
// ---------------------------------------------------------------------------

function dependencySort(list: TaskDependencyRef[]): TaskDependencyRef[] {
  const number = (identifier: string) => {
    const parsed = Number(identifier.split("-").at(-1));
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  };
  return [...list].sort(
    (a, b) =>
      (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) ||
      number(a.identifier) - number(b.identifier) ||
      a.identifier.localeCompare(b.identifier) ||
      a.id.localeCompare(b.id),
  );
}

/** Keeps the ref to one task in another task's dependency list in step, or adds/removes it. */
function syncDependencyRef(
  list: TaskDependencyRef[],
  present: boolean,
  ref: TaskDependencyRef,
): TaskDependencyRef[] {
  const has = list.some((dep) => dep.id === ref.id);
  if (!present) return has ? list.filter((dep) => dep.id !== ref.id) : list;
  return dependencySort(has ? list.map((dep) => (dep.id === ref.id ? ref : dep)) : [...list, ref]);
}

export type DependencyFields = Pick<CachedTask, "dependsOn" | "requiredBy" | "openDependencies">;
export type DependencyRefChange = {
  before: TaskDependencyRef | undefined;
  after: TaskDependencyRef | undefined;
};
export type DependencyRefChanges = Map<string, DependencyRefChange>;
/** Changes to one task's dependency refs, by ref id in each field. */
export type TaskDependencyChanges = {
  dependsOn: DependencyRefChanges;
  requiredBy: DependencyRefChanges;
};
export type DependencyNeighborChange = { id: string; changes: TaskDependencyChanges };

export function emptyTaskDependencyChanges(): TaskDependencyChanges {
  return { dependsOn: new Map(), requiredBy: new Map() };
}

function fieldDependencyChanges(
  before: TaskDependencyRef[] | undefined,
  after: TaskDependencyRef[] | undefined,
): DependencyRefChanges {
  const beforeById = new Map((Array.isArray(before) ? before : []).map((ref) => [ref.id, ref] as const));
  const afterById = new Map((Array.isArray(after) ? after : []).map((ref) => [ref.id, ref] as const));
  const changes: DependencyRefChanges = new Map();
  for (const id of new Set([...beforeById.keys(), ...afterById.keys()])) {
    const oldRef = beforeById.get(id);
    const newRef = afterById.get(id);
    if (oldRef && newRef && sameRef(oldRef, newRef)) continue;
    if (!oldRef && !newRef) continue;
    changes.set(id, { before: oldRef, after: newRef });
  }
  return changes;
}

/** Dependency ref changes from one cached task state to another. */
export function taskDependencyChanges(
  before: Pick<CachedTask, "dependsOn" | "requiredBy">,
  after: Pick<CachedTask, "dependsOn" | "requiredBy">,
): TaskDependencyChanges {
  return {
    dependsOn: fieldDependencyChanges(before.dependsOn, after.dependsOn),
    requiredBy: fieldDependencyChanges(before.requiredBy, after.requiredBy),
  };
}

export function hasDependencyChanges(changes: TaskDependencyChanges): boolean {
  return changes.dependsOn.size > 0 || changes.requiredBy.size > 0;
}

export function composeTaskDependencyChanges(
  older: TaskDependencyChanges,
  newer: TaskDependencyChanges,
): TaskDependencyChanges {
  const composeField = (first: DependencyRefChanges, second: DependencyRefChanges): DependencyRefChanges => {
    const out: DependencyRefChanges = new Map();
    for (const [id, change] of first) out.set(id, { ...change });
    for (const [id, change] of second) {
      const previous = out.get(id);
      if (!previous) {
        out.set(id, { ...change });
        continue;
      }
      const combined = { before: previous.before, after: change.after };
      if (
        (!combined.before && !combined.after) ||
        (combined.before && combined.after && sameRef(combined.before, combined.after))
      ) {
        out.delete(id);
      } else {
        out.set(id, combined);
      }
    }
    return out;
  };
  return {
    dependsOn: composeField(older.dependsOn, newer.dependsOn),
    requiredBy: composeField(older.requiredBy, newer.requiredBy),
  };
}

/**
 * Updates the dependency refs in other cached tasks after one task changes title, status or stage, or
 * its own dependency list. Keeps `openDependencies` right so waiting pills and the Waiting/Ready filter
 * follow at once, without waiting for a refetch.
 */
export function updateDependencyNeighbors(
  qc: QueryClient,
  task: CachedTask,
  opts: { predicted?: boolean; onChange?: (change: DependencyNeighborChange) => void } = {},
): void {
  const ref: TaskDependencyRef = {
    id: task.id,
    identifier: task.identifier,
    title: task.title,
    status: task.status,
    stageId: task.stageId,
  };
  const neighborIds = new Set<string>();
  const add = (id: string) => {
    if (id !== task.id) neighborIds.add(id);
  };
  for (const dep of task.dependsOn) add(dep.id);
  for (const dep of task.requiredBy) add(dep.id);
  for (const query of taskQueries(qc)) {
    const { queryKey, state } = query;
    if (queryKey[0] === "task" && queryKey.length === 2 && isTaskObject(state.data)) {
      const held = state.data;
      if (held.id !== task.id) {
        if (held.dependsOn.some((dep) => dep.id === task.id)) add(held.id);
        if (held.requiredBy.some((dep) => dep.id === task.id)) add(held.id);
      }
      continue;
    }
    const view = viewOf(queryKey);
    if (!view) continue;
    for (const [, tasks] of listsOf(view, state.data)) {
      for (const held of tasks) {
        if (held.id === task.id) continue;
        if (held.dependsOn.some((dep) => dep.id === task.id)) add(held.id);
        if (held.requiredBy.some((dep) => dep.id === task.id)) add(held.id);
      }
    }
  }
  for (const id of neighborIds) {
    const current = findTaskInCaches(qc, id);
    if (!current) continue;
    const dependsOnPresent = task.requiredBy.some((dep) => dep.id === id);
    const requiredByPresent = task.dependsOn.some((dep) => dep.id === id);
    const dependsOn = syncDependencyRef(current.dependsOn, dependsOnPresent, ref);
    const requiredBy = syncDependencyRef(current.requiredBy, requiredByPresent, ref);
    const openDependencies = dependsOn.filter((dep) => dep.status === "open").length;
    const changed =
      !sameDependencyList(dependsOn, current.dependsOn) ||
      !sameDependencyList(requiredBy, current.requiredBy) ||
      openDependencies !== current.openDependencies;
    if (!changed) continue;
    const nextTask = { ...current, dependsOn, requiredBy, openDependencies };
    opts.onChange?.({ id, changes: taskDependencyChanges(current, nextTask) });
    if (isDeleting(qc, id)) {
      patchTask(qc, id, () => nextTask);
    } else {
      placeTask(qc, nextTask, {
        before: current,
        predicted: opts.predicted ?? true,
      });
    }
  }
}

function sameDependencyList(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type DependencyFieldChanges = { dependsOn: boolean; requiredBy: boolean };

export function dependencyFieldChanges(
  before: Pick<CachedTask, "dependsOn" | "requiredBy">,
  after: Pick<CachedTask, "dependsOn" | "requiredBy">,
): DependencyFieldChanges {
  return {
    dependsOn: !sameDependencyList(before.dependsOn, after.dependsOn),
    requiredBy: !sameDependencyList(before.requiredBy, after.requiredBy),
  };
}

const isOpenRef = (ref: TaskDependencyRef) => ref.status === "open";

function sameRef(a: TaskDependencyRef, b: TaskDependencyRef): boolean {
  return (
    a.id === b.id &&
    a.identifier === b.identifier &&
    a.title === b.title &&
    a.status === b.status &&
    a.stageId === b.stageId
  );
}

function restoreFieldChanges(
  current: TaskDependencyRef[] | undefined,
  changes: DependencyRefChanges,
): { list: TaskDependencyRef[] | undefined; changed: boolean } {
  if (!Array.isArray(current) || changes.size === 0) {
    return { list: current, changed: false };
  }
  let next = [...current];
  let changed = false;
  for (const [id, change] of changes) {
    const at = next.findIndex((ref) => ref.id === id);
    const currentRef = at >= 0 ? next[at] : undefined;
    if (change.after) {
      if (!currentRef) continue;
      if (!change.before) {
        // This change added the ref; a later update to its fields doesn't make it someone else's.
        next.splice(at, 1);
        changed = true;
      } else if (sameRef(currentRef, change.after)) {
        next[at] = change.before;
        changed = true;
      }
    } else if (change.before && !currentRef) {
      next.push(change.before);
      changed = true;
    }
  }
  if (changed) next = dependencySort(next);
  return { list: next, changed };
}

function changesOpenDelta(changes: DependencyRefChanges): number {
  let delta = 0;
  for (const { before, after } of changes.values()) {
    delta += (before && isOpenRef(before) ? 1 : 0) - (after && isOpenRef(after) ? 1 : 0);
  }
  return delta;
}

function applyTaskDependencyChanges(task: CachedTask, changes: TaskDependencyChanges): CachedTask {
  if (!hasDependencyChanges(changes)) return task;
  const depends = restoreFieldChanges(
    Array.isArray(task.dependsOn) ? task.dependsOn : undefined,
    changes.dependsOn,
  );
  const required = restoreFieldChanges(
    Array.isArray(task.requiredBy) ? task.requiredBy : undefined,
    changes.requiredBy,
  );
  let openDependencies = task.openDependencies;
  if (depends.changed && depends.list) {
    openDependencies = depends.list.filter(isOpenRef).length;
  } else if (!Array.isArray(task.dependsOn) && changes.dependsOn.size > 0) {
    openDependencies += changesOpenDelta(changes.dependsOn);
  }
  let changed = false;
  const next: CachedTask = { ...task };
  if (depends.changed && depends.list) {
    next.dependsOn = depends.list;
    changed = true;
  }
  if (required.changed && required.list) {
    next.requiredBy = required.list;
    changed = true;
  }
  if (openDependencies !== task.openDependencies) {
    next.openDependencies = openDependencies;
    changed = true;
  }
  return changed ? next : task;
}

/** Undoes one prediction's dependency changes, one ref at a time, leaving later changes alone. */
export function restoreTaskDependencyChanges(
  qc: QueryClient,
  id: string,
  changes: TaskDependencyChanges,
): void {
  if (!hasDependencyChanges(changes)) return;
  patchTask(qc, id, (task) => applyTaskDependencyChanges(task, changes));
  refreshTaskDependencyFields(qc, id);
}

// ---------------------------------------------------------------------------
// Rollback
// ---------------------------------------------------------------------------

type SavedEntry = {
  list: string;
  index: number;
  entry: CachedTask;
  order?: string[];
  sorted?: boolean;
} | null;
type SavedAttention = {
  reminders: Array<{
    index: number;
    entry: HomeTaskGroups["reminders"][number];
    order?: string[];
    sorted?: boolean;
  }>;
  needsYou: Array<{ index: number; entry: HomeTaskGroups["needsYou"][number]; order?: string[] }>;
  assignedToYou: Array<{
    index: number;
    entry: HomeTaskGroups["assignedToYou"][number];
    order?: string[];
  }>;
};
export type TaskSnapshot = {
  id: string;
  saved: Array<[Query, SavedEntry | CachedTask]>;
  attention: Array<[Query, SavedAttention]>;
};

const EMPTY_DEPS: DependencyFields = { dependsOn: [], requiredBy: [], openDependencies: 0 };

function depsOf(task: Pick<CachedTask, "dependsOn" | "requiredBy" | "openDependencies">): DependencyFields {
  const dependsOn = Array.isArray(task.dependsOn) ? task.dependsOn : [];
  const requiredBy = Array.isArray(task.requiredBy) ? task.requiredBy : [];
  return {
    dependsOn,
    requiredBy,
    openDependencies: Array.isArray(task.dependsOn)
      ? dependsOn.filter(isOpenRef).length
      : task.openDependencies,
  };
}

function currentDeps(task: CachedTask, fallback: DependencyFields): DependencyFields {
  const dependsOn = Array.isArray(task.dependsOn) ? task.dependsOn : fallback.dependsOn;
  const requiredBy = Array.isArray(task.requiredBy) ? task.requiredBy : fallback.requiredBy;
  return {
    dependsOn,
    requiredBy,
    openDependencies: Array.isArray(task.dependsOn)
      ? task.dependsOn.filter(isOpenRef).length
      : task.openDependencies,
  };
}

function dependencyRef({ id, identifier, title, status, stageId }: CachedTask): TaskDependencyRef {
  return { id, identifier, title, status, stageId };
}

function cachedTaskCopies(qc: QueryClient): Array<{ task: CachedTask; inView: boolean }> {
  const copies: Array<{ task: CachedTask; inView: boolean }> = [];
  for (const query of taskQueries(qc)) {
    const { queryKey, state } = query;
    const { data } = state;
    if (queryKey[0] === "task" && queryKey.length === 2) {
      if (isTaskObject(data)) copies.push({ task: data, inView: false });
      continue;
    }
    const view = viewOf(queryKey);
    if (!view) continue;
    for (const [, tasks] of listsOf(view, data)) {
      for (const task of tasks) copies.push({ task, inView: true });
    }
    if (view === "home") {
      const home = data as HomeTaskGroups;
      for (const task of home.reminders ?? []) copies.push({ task, inView: true });
      for (const question of home.needsYou ?? []) copies.push({ task: question.task, inView: true });
    }
  }
  return copies;
}

/** The task's dependency fields as the caches show them right now, for a re-inserted entry. */
function liveDependencyFields(
  copies: Array<{ task: CachedTask; inView: boolean }>,
  id: string,
  fallback: DependencyFields,
): DependencyFields {
  const byId = new Map<string, CachedTask>();
  for (const { task } of copies) {
    const held = byId.get(task.id);
    if (!held || task.updatedAt > held.updatedAt) byId.set(task.id, task);
  }
  const others = [...byId.values()].filter((task) => task.id !== id);
  const knownIds = new Set(byId.keys());
  const dependsOn = others
    .filter((other) => Array.isArray(other.requiredBy) && other.requiredBy.some((ref) => ref.id === id))
    .map(dependencyRef);
  const requiredBy = others
    .filter((other) => Array.isArray(other.dependsOn) && other.dependsOn.some((ref) => ref.id === id))
    .map(dependencyRef);
  for (const ref of fallback.dependsOn) {
    if (!knownIds.has(ref.id) && !dependsOn.some((held) => held.id === ref.id)) dependsOn.push(ref);
  }
  for (const ref of fallback.requiredBy) {
    if (!knownIds.has(ref.id) && !requiredBy.some((held) => held.id === ref.id)) requiredBy.push(ref);
  }
  const sortedDependsOn = dependencySort(dependsOn);
  return {
    dependsOn: sortedDependsOn,
    requiredBy: dependencySort(requiredBy),
    openDependencies: sortedDependsOn.filter(isOpenRef).length,
  };
}

/** Refreshes a task's dependency ref fields from the newest cached copies of those tasks. */
export function refreshTaskDependencyRefs(qc: QueryClient, task: CachedTask): CachedTask {
  const copies = cachedTaskCopies(qc);
  const byId = new Map<string, CachedTask>();
  for (const { task: copy } of copies) {
    const held = byId.get(copy.id);
    if (!held || copy.updatedAt > held.updatedAt) byId.set(copy.id, copy);
  }
  const refresh = (refs: TaskDependencyRef[]) =>
    dependencySort(
      refs.map((ref) => {
        const latest = byId.get(ref.id);
        return latest ? dependencyRef(latest) : ref;
      }),
    );
  const dependsOn = refresh(task.dependsOn);
  return {
    ...task,
    dependsOn,
    requiredBy: refresh(task.requiredBy),
    openDependencies: dependsOn.filter(isOpenRef).length,
  };
}

/** Updates a cached task's dependency refs to match the newest cached copies of those tasks. */
export function refreshTaskDependencyFields(qc: QueryClient, id: string): void {
  const task = findTaskInCaches(qc, id);
  if (!task) return;
  const refreshed = refreshTaskDependencyRefs(qc, task);
  patchTask(qc, task.id, (entry) => ({
    ...entry,
    dependsOn: refreshed.dependsOn,
    requiredBy: refreshed.requiredBy,
    openDependencies: refreshed.openDependencies,
  }));
}

/** Uses the newest cached copy of each referenced task so restored refs are not stale predictions. */
function refreshDependencyFields(
  copies: Array<{ task: CachedTask; inView: boolean }>,
  deps: DependencyFields,
): DependencyFields {
  const byId = new Map<string, CachedTask>();
  for (const { task } of copies) {
    const held = byId.get(task.id);
    if (!held || task.updatedAt > held.updatedAt) byId.set(task.id, task);
  }
  const refresh = (refs: TaskDependencyRef[]) =>
    dependencySort(
      refs.map((ref) => {
        const latest = byId.get(ref.id);
        return latest ? dependencyRef(latest) : ref;
      }),
    );
  const dependsOn = refresh(deps.dependsOn);
  return {
    dependsOn,
    requiredBy: refresh(deps.requiredBy),
    openDependencies: dependsOn.filter(isOpenRef).length,
  };
}

function taskEntryInQuery(query: Query, id: string): CachedTask | undefined {
  const { data } = query.state;
  if (data === undefined) return undefined;
  const view = viewOf(query.queryKey);
  if (!view) {
    return query.queryKey[0] === "task" && query.queryKey.length === 2 && isTaskObject(data) && data.id === id
      ? data
      : undefined;
  }
  for (const [, tasks] of listsOf(view, data)) {
    const found = tasks.find((task) => task.id === id);
    if (found) return found;
  }
  if (view === "home") {
    const home = data as HomeTaskGroups;
    const reminder = (home.reminders ?? []).find((task) => task.id === id);
    if (reminder) return reminder;
    return (home.needsYou ?? []).find((question) => question.task.id === id)?.task;
  }
  return undefined;
}

function snapshotDeps(snapshot: TaskSnapshot): DependencyFields {
  for (const [, before] of snapshot.saved) {
    if (!before) continue;
    if (isTaskObject(before) && !("list" in before)) return depsOf(before);
    if (typeof before === "object" && "entry" in before) return depsOf(before.entry);
  }
  for (const [, attention] of snapshot.attention) {
    const reminder = attention.reminders[0]?.entry;
    if (reminder) return depsOf(reminder);
    const question = attention.needsYou[0]?.entry;
    if (question) return depsOf(question.task);
    const assigned = attention.assignedToYou[0]?.entry;
    if (assigned) return depsOf(assigned);
  }
  return EMPTY_DEPS;
}

export type RestoreTaskOptions = {
  qc?: QueryClient;
  /** Keep dependencies as cached now; dependency writes roll their own ref changes back separately. */
  keepCurrentDeps?: boolean;
};

/** Remembers one task's entry and place in each cache, so undoing it never touches other tasks. */
export function snapshotTask(qc: QueryClient, id: string): TaskSnapshot {
  const saved: TaskSnapshot["saved"] = [];
  const attention: TaskSnapshot["attention"] = [];
  const tz = safeTimezone(qc.getQueryData<Settings>(queryKeys.settings)?.personal.timezone);
  const isSorted = <T>(list: readonly T[], compare: (a: T, b: T) => number) =>
    list.every((item, index) => index === 0 || compare(list[index - 1] as T, item) <= 0);
  for (const query of taskQueries(qc)) {
    const { data } = query.state;
    const view = viewOf(query.queryKey);
    if (view) {
      let place: SavedEntry = null;
      for (const [list, tasks] of listsOf(view, data)) {
        const index = tasks.findIndex((t) => t.id === id);
        const entry = tasks[index];
        if (entry) {
          place = {
            list,
            index,
            entry,
            order: tasks.map((task) => task.id),
            sorted: isSorted(tasks, compareTasks(view, list, tz)),
          };
        }
      }
      saved.push([query, place]);
      if (view === "home") {
        const home = data as HomeTaskGroups;
        const reminderOrder = (home.reminders ?? []).map((entry) => entry.id);
        const reminderCompare = compareTasks("home", "", tz);
        const reminderSorted = isSorted(home.reminders ?? [], reminderCompare);
        const questionOrder = (home.needsYou ?? []).map((entry) => entry.task.id);
        const assignedOrder = (home.assignedToYou ?? []).map((entry) => entry.id);
        const reminders = (home.reminders ?? []).flatMap((entry, index) =>
          entry.id === id ? [{ index, entry, order: reminderOrder, sorted: reminderSorted }] : [],
        );
        const needsYou = (home.needsYou ?? []).flatMap((entry, index) =>
          entry.task.id === id ? [{ index, entry, order: questionOrder }] : [],
        );
        const assignedToYou = (home.assignedToYou ?? []).flatMap((entry, index) =>
          entry.id === id ? [{ index, entry, order: assignedOrder }] : [],
        );
        if (reminders.length || needsYou.length || assignedToYou.length) {
          attention.push([query, { reminders, needsYou, assignedToYou }]);
        }
      }
    } else if (query.queryKey[0] === "task" && query.queryKey.length === 2) {
      if (isTaskObject(data) && data.id === id) saved.push([query, data]);
    }
  }
  return { id, saved, attention };
}

function insertionIndex(order: string[] | undefined, id: string, currentIds: string[], fallback: number) {
  const current = new Map(currentIds.map((currentId, index) => [currentId, index]));
  const at = order?.indexOf(id) ?? -1;
  if (order && at >= 0) {
    for (let i = at - 1; i >= 0; i -= 1) {
      const index = current.get(order[i] as string);
      if (index !== undefined) return index + 1;
    }
    for (let i = at + 1; i < order.length; i += 1) {
      const index = current.get(order[i] as string);
      if (index !== undefined) return index;
    }
  }
  return Math.min(fallback, currentIds.length);
}

/** Places by sort order within the bounds its saved neighbours still allow. */
function sortedInsertionIndex(
  order: string[] | undefined,
  id: string,
  currentIds: string[],
  sortedPosition: number,
) {
  const current = new Map(currentIds.map((currentId, index) => [currentId, index]));
  let min = 0;
  let max = currentIds.length;
  const at = order?.indexOf(id) ?? -1;
  if (order && at >= 0) {
    for (let i = at - 1; i >= 0; i -= 1) {
      const index = current.get(order[i] as string);
      if (index !== undefined) {
        min = index + 1;
        break;
      }
    }
    for (let i = at + 1; i < order.length; i += 1) {
      const index = current.get(order[i] as string);
      if (index !== undefined) {
        max = index;
        break;
      }
    }
  }
  if (min > max) return sortedPosition;
  return Math.max(min, Math.min(max, sortedPosition));
}

function restoreSavedEntries<T>(
  current: T[] | undefined,
  saved: Array<{ index: number; entry: T; order?: string[]; sorted?: boolean }>,
  id: string,
  idOf: (entry: T) => string,
  compare?: (a: T, b: T) => number,
): T[] | undefined {
  if (!current || saved.length === 0) return current;
  const next = [...current];
  for (const { index, entry, order, sorted } of saved) {
    const at = next.findIndex((item) => idOf(item) === id);
    if (at >= 0) {
      next[at] = entry;
      continue;
    }
    let position: number;
    if (sorted && compare) {
      const found = next.findIndex((item) => compare(entry, item) < 0);
      const sortedPosition = found < 0 ? next.length : found;
      position = sortedInsertionIndex(order, id, next.map(idOf), sortedPosition);
    } else {
      position = insertionIndex(order, id, next.map(idOf), index);
    }
    next.splice(position, 0, entry);
  }
  return next;
}

export function restoreTask(
  snapshot: TaskSnapshot,
  { qc, keepCurrentDeps = true }: RestoreTaskOptions = {},
): void {
  const { id, saved, attention = [] } = snapshot;
  if (qc) deletingTasks.get(qc)?.delete(id);
  const fallback = snapshotDeps(snapshot);
  const copies = qc ? cachedTaskCopies(qc) : [];
  const liveDeps = qc ? liveDependencyFields(copies, id, fallback) : fallback;
  const resolveDeps = (current: CachedTask | undefined, entryDeps: DependencyFields): DependencyFields => {
    const refreshedEntry = qc ? refreshDependencyFields(copies, entryDeps) : entryDeps;
    if (keepCurrentDeps) return current ? currentDeps(current, entryDeps) : liveDeps;
    return refreshedEntry;
  };

  for (const [query, before] of saved) {
    const view = viewOf(query.queryKey);
    if (query.state.data === undefined) continue;
    const current = taskEntryInQuery(query, id);
    if (!view) {
      const entry = before as CachedTask;
      writeQuery(query, { ...entry, ...resolveDeps(current, depsOf(entry)) });
      continue;
    }
    const place = before as SavedEntry;
    if (!place) {
      writeQuery(
        query,
        mapLists(view, query.state.data, (tasks) => {
          const index = tasks.findIndex((t) => t.id === id);
          return index < 0 ? tasks : tasks.toSpliced(index, 1);
        }),
      );
      continue;
    }
    const restored = { ...place.entry, ...resolveDeps(current, depsOf(place.entry)) };
    writeQuery(
      query,
      mapLists(view, query.state.data, (tasks, list) => {
        const index = tasks.findIndex((t) => t.id === id);
        if (index < 0 && list !== place.list) return tasks;
        const others = index < 0 ? tasks : tasks.toSpliced(index, 1);
        if (list !== place.list) return others;
        let at: number;
        if (place.sorted) {
          const tz = qc
            ? safeTimezone(qc.getQueryData<Settings>(queryKeys.settings)?.personal.timezone)
            : "UTC";
          const compare = compareTasks(view, list, tz);
          const found = others.findIndex((task) => compare(restored, task) < 0);
          at = found < 0 ? others.length : found;
        } else {
          at = insertionIndex(
            place.order,
            id,
            others.map((task) => task.id),
            place.index,
          );
        }
        return others.toSpliced(at, 0, restored);
      }),
    );
  }
  for (const [query, before] of attention) {
    const home = query.state.data as HomeTaskGroups | undefined;
    if (!home) continue;
    const current = taskEntryInQuery(query, id);
    const remindersSaved = before.reminders.map(({ index, entry, order, sorted }) => ({
      index,
      order,
      sorted,
      entry: { ...entry, ...resolveDeps(current, depsOf(entry)) },
    }));
    const needsYouSaved = before.needsYou.map(({ index, entry, order }) => ({
      index,
      order,
      entry: { ...entry, task: { ...entry.task, ...resolveDeps(current, depsOf(entry.task)) } },
    }));
    const assignedSaved = (before.assignedToYou ?? []).map(({ index, entry, order }) => ({
      index,
      order,
      entry: { ...entry, ...resolveDeps(current, depsOf(entry)) },
    }));
    const tz = qc ? safeTimezone(qc.getQueryData<Settings>(queryKeys.settings)?.personal.timezone) : "UTC";
    const reminders = restoreSavedEntries(
      home.reminders,
      remindersSaved,
      id,
      (entry) => entry.id,
      compareTasks("home", "", tz),
    );
    const needsYou = restoreSavedEntries(home.needsYou, needsYouSaved, id, (entry) => entry.task.id);
    const assignedBefore = home.assignedToYou ?? [];
    const assignedToYou =
      restoreSavedEntries(assignedBefore, assignedSaved, id, (entry) => entry.id) ?? assignedBefore;
    if (reminders !== home.reminders || needsYou !== home.needsYou || assignedToYou !== assignedBefore) {
      const counts = { ...home.counts } as HomeTaskGroups["counts"];
      if (assignedToYou !== assignedBefore) {
        const delta = assignedToYou.length - assignedBefore.length;
        if (delta) counts.assignedToYou = Math.max(0, (counts.assignedToYou ?? 0) + delta);
      }
      writeQuery(query, {
        ...home,
        ...(reminders !== home.reminders ? { reminders } : {}),
        ...(needsYou !== home.needsYou ? { needsYou } : {}),
        ...(assignedToYou !== assignedBefore ? { assignedToYou } : {}),
        counts,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Fetches and invalidation
// ---------------------------------------------------------------------------

function refetchQueries(qc: QueryClient, queries: Query[]): void {
  if (queries.length === 0) return;
  const wanted = new Set(queries);
  void qc.invalidateQueries({ predicate: (query) => wanted.has(query) });
}

/** Stops fetches that started before a write, whose answers would undo it. Returns them. */
export function cancelTaskFetches(qc: QueryClient): Query[] {
  const fetching = qc
    .getQueryCache()
    .getAll()
    .filter(
      ({ queryKey, state }) =>
        state.fetchStatus !== "idle" &&
        (viewOf(queryKey) !== null ||
          queryKey[0] === "boards" ||
          (queryKey[0] === "task" && queryKey.length === 2)),
    );
  // Cancelling reverts the query synchronously, so writes right after this stick.
  for (const query of fetching) void query.cancel({ revert: true });
  return fetching;
}

export { refetchQueries };

/** The id and the key a board may be cached under. */
export function resolveBoardKeys(qc: QueryClient, idOrKey: string): string[] {
  const keys = new Set<string>([idOrKey]);
  const add = (board: Pick<Board, "id" | "key">) => {
    if (board.id !== idOrKey && board.key.toUpperCase() !== idOrKey.toUpperCase()) return;
    keys.add(board.id);
    keys.add(board.key);
  };
  for (const [, data] of qc.getQueriesData<BoardListResult>({ queryKey: queryKeys.boards() })) {
    data?.forEach(add);
  }
  for (const [key, data] of qc.getQueriesData<Board>({ queryKey: ["board"] })) {
    if (key.length === 2 && data) add(data);
  }
  return [...keys];
}

/** Whether cached data holds a task or comment that mentions one of `taskIds`. */
export function mentionsTask(data: unknown, taskIds: ReadonlySet<string>): boolean {
  const seen = new Set<object>();
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (seen.has(value)) return false;
    seen.add(value);
    if (Array.isArray(value)) return value.some(visit);
    const record = value as { mentions?: unknown };
    if (Array.isArray(record.mentions)) {
      for (const mention of record.mentions) {
        if (mention && typeof mention === "object" && taskIds.has(String((mention as { id?: unknown }).id))) {
          return true;
        }
      }
    }
    return Object.values(record).some(visit);
  };
  return visit(data);
}

/** Refetches cached tasks and comments that mention any of `taskIds`. */
export function invalidateMentioningTasks(qc: QueryClient, taskIds: readonly string[]): void {
  if (taskIds.length === 0) return;
  const ids = new Set(taskIds);
  void qc.invalidateQueries({ predicate: ({ state }) => mentionsTask(state.data, ids) });
}

/** Refetches every view that shows tasks: for changes a mutation's response doesn't fully describe. */
export function invalidateTaskViews(qc: QueryClient): void {
  void qc.invalidateQueries({
    predicate: ({ queryKey }) =>
      viewOf(queryKey) !== null ||
      ["boards", "activity"].includes(String(queryKey[0])) ||
      (queryKey[0] === "task" && queryKey[2] !== "comments"),
  });
}
