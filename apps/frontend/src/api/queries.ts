import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
  Board,
  BoardCardsQuery,
  BoardListQuery,
  BoardListResult,
  CalendarQuery,
  MeResponse,
  Settings,
  Task,
} from "@taskboard/client";
import { cardsQueryFor } from "../components/board/filters";
import { parseBoardSearch } from "../components/board/search";
import { buildMondayMonthGrid, dayKey, safeTimezone, stepYearMonth } from "../lib/date";
import { fetchAllOpenTasks } from "../lib/reassignTasks";
import { api, recoverInterval } from "./client";
import { withPendingDefaultStages } from "./defaultStages";
import { queryKeys } from "./keys";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Query options shared by the hooks and the code that loads data before a page renders. */

export const meQuery = queryOptions<MeResponse | null>({
  queryKey: queryKeys.auth,
  queryFn: () => api.auth.me(),
  retry: false,
  // A missing server is tried again in the background; a 401 is final and goes to login.
  refetchInterval: recoverInterval,
  staleTime: 30_000,
});

export const boardsQuery = (query?: BoardListQuery) =>
  queryOptions({ queryKey: queryKeys.boards(query), queryFn: () => api.boards.list(query) });

export const settingsQuery = queryOptions({
  queryKey: queryKeys.settings,
  queryFn: async ({ client }) => withPendingDefaultStages(client, await api.settings.get()),
});

export const homeQuery = queryOptions({ queryKey: queryKeys.home(), queryFn: () => api.home.get() });

export const agentChangesQuery = queryOptions({
  queryKey: queryKeys.agentChanges,
  queryFn: () => api.agentChanges.list(),
});

/** A board, starting from its row in the boards list, which has the same fields. */
export function boardQuery(qc: QueryClient, id: string) {
  const list = () => qc.getQueryState<BoardListResult>(queryKeys.boards());
  return queryOptions({
    queryKey: queryKeys.board(id),
    queryFn: () => api.boards.get(id),
    refetchInterval: recoverInterval,
    initialData: (): Board | undefined =>
      list()?.data?.find((b) => b.id === id || b.key.toUpperCase() === id.toUpperCase()),
    initialDataUpdatedAt: () => (list()?.isInvalidated ? 0 : list()?.dataUpdatedAt),
  });
}

export const cardsQuery = (boardId: string, query: BoardCardsQuery) =>
  queryOptions({
    queryKey: queryKeys.boardCards(boardId, query),
    queryFn: () => api.boards.cards(boardId, query),
  });

export const stagesQuery = (boardId: string) =>
  queryOptions({ queryKey: queryKeys.stages(boardId), queryFn: () => api.stages.list(boardId) });

export const labelsQuery = (boardId: string) =>
  queryOptions({ queryKey: queryKeys.labels(boardId), queryFn: () => api.labels.list(boardId) });

export const propertiesQuery = (boardId: string) =>
  queryOptions({
    queryKey: queryKeys.properties(boardId),
    queryFn: () => api.properties.list(boardId),
  });

/** A task under its id or its key, starting from the other one when that is already loaded. */
export function taskQuery(qc: QueryClient, idOrKey: string) {
  const loaded = () =>
    qc.getQueryCache().find<Task>({
      queryKey: ["task"],
      exact: false,
      predicate: ({ queryKey, state }) => {
        const task = state.data as Task | undefined;
        return (
          queryKey.length === 2 &&
          Boolean(task && (task.id === idOrKey || task.identifier === idOrKey.toUpperCase()))
        );
      },
    })?.state;
  return queryOptions({
    queryKey: queryKeys.task(idOrKey),
    queryFn: () => api.tasks.get(idOrKey),
    initialData: () => loaded()?.data,
    initialDataUpdatedAt: () => (loaded()?.isInvalidated ? 0 : loaded()?.dataUpdatedAt),
  });
}

export const subtasksQuery = (idOrKey: string) =>
  queryOptions({
    queryKey: queryKeys.taskSubtasks(idOrKey),
    queryFn: () => api.tasks.subtasks(idOrKey),
  });

/** Every open task of one person, however many pages that takes. */
export const openTasksQuery = (userId: string) =>
  queryOptions({
    queryKey: queryKeys.openTasksOf(userId),
    queryFn: () => fetchAllOpenTasks(userId, (query) => api.tasks.list(query)),
  });

export const calendarQuery = (query: CalendarQuery) =>
  queryOptions({ queryKey: queryKeys.calendar(query), queryFn: () => api.calendar.list(query) });

// ---------------------------------------------------------------------------
// Loading a page's data ahead of its components. Nothing here waits or throws: the hooks pick up the
// same queries, finished or not, and fresh ones aren't requested again.
// ---------------------------------------------------------------------------

function isSignedIn(me: MeResponse | null | undefined): boolean {
  return Boolean(me && (me.user || me.token));
}

/**
 * Runs `load` only once the session is known to be signed in, so no page data is requested (and
 * logged as 401) before login. It never starts another session request when one already failed.
 */
export function whenSignedIn(qc: QueryClient, load: () => void): void {
  const cached = qc.getQueryData<MeResponse | null>(queryKeys.auth);
  if (isSignedIn(cached)) {
    load();
    return;
  }
  if (cached !== undefined) return;
  const state = qc.getQueryState(queryKeys.auth);
  if (!state) {
    void qc.prefetchQuery(meQuery).then(() => {
      if (isSignedIn(qc.getQueryData<MeResponse | null>(queryKeys.auth))) load();
    });
    return;
  }
  if (state.status !== "pending") return;
  const pending = qc.getQueryCache().find<MeResponse | null>({ queryKey: queryKeys.auth })?.promise;
  if (!pending) return;
  void pending.then(
    (me) => {
      if (isSignedIn(me)) load();
    },
    () => undefined,
  );
}

export function preloadHome(qc: QueryClient): void {
  whenSignedIn(qc, () => {
    void qc.prefetchQuery(boardsQuery());
    void qc.prefetchQuery(settingsQuery);
    void qc.prefetchQuery(homeQuery);
    void qc.prefetchQuery(agentChangesQuery);
  });
}

/** `idOrKey` is the board as the URL names it; the caches of its cards and labels use its id. */
export function preloadBoard(qc: QueryClient, idOrKey: string, search: Record<string, unknown>): void {
  whenSignedIn(qc, () => {
    void qc.prefetchQuery(boardsQuery());
    const settingsLoaded = qc.prefetchQuery(settingsQuery);
    const boardLoaded = qc.prefetchQuery(boardQuery(qc, idOrKey));
    const loadContents = () => {
      const id =
        qc.getQueryData<Board>(queryKeys.board(idOrKey))?.id ?? (UUID.test(idOrKey) ? idOrKey : undefined);
      if (!id) return false;
      const settings = qc.getQueryData<Settings>(queryKeys.settings);
      const tz = safeTimezone(
        settings?.personal.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
      const parsed = parseBoardSearch(search);
      const { view: _view, ...filters } = parsed;
      // A property filter or sort is only valid once the board's properties are known.
      if (!parsed.prop && !parsed.sortProp) {
        void qc.prefetchQuery(cardsQuery(id, cardsQueryFor(filters, dayKey(new Date(), tz))));
      }
      void qc.prefetchQuery(labelsQuery(id));
      void qc.prefetchQuery(propertiesQuery(id));
      return true;
    };
    // A board opened by its key before anything is loaded has no known id until it arrives.
    if (!loadContents()) void Promise.all([boardLoaded, settingsLoaded]).then(loadContents);
  });
}

export function preloadCalendar(qc: QueryClient, month: string | undefined): void {
  whenSignedIn(qc, () => {
    void qc.prefetchQuery(boardsQuery());
    void qc.prefetchQuery(settingsQuery);
    const settings = qc.getQueryData<Settings>(queryKeys.settings);
    const { from, to } = buildMondayMonthGrid(
      month ?? dayKey(new Date(), safeTimezone(settings?.personal.timezone)).slice(0, 7),
    );
    void qc.prefetchQuery(calendarQuery({ from, to }));
  });
}

/** Loads the months before and after a calendar grid, so stepping to them shows no wait. */
export function preloadAdjacentMonths(qc: QueryClient, grid: CalendarQuery): void {
  // The grid spans whole weeks, so its first days can belong to the previous month; day 15 can't.
  const middle = new Date((Date.parse(grid.from) + Date.parse(grid.to)) / 2).toISOString().slice(0, 7);
  const assignee = grid.assigneeId !== undefined ? { assigneeId: grid.assigneeId } : {};
  for (const step of [1, -1]) {
    const { from, to } = buildMondayMonthGrid(stepYearMonth(middle, step));
    void qc.prefetchQuery(calendarQuery({ from, to, ...assignee }));
  }
}
