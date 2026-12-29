import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
  Board,
  BoardCardsQuery,
  BoardListQuery,
  BoardListResult,
  CalendarQuery,
  Settings,
  Task,
} from "@taskboard/client";
import { cardsQueryFor } from "../components/board/filters";
import { parseBoardSearch } from "../components/board/search";
import { buildMondayMonthGrid, dayKey, safeTimezone, stepYearMonth } from "../lib/date";
import { fetchAllOpenTasks } from "../lib/reassignTasks";
import { loadMe, recoverInterval } from "./client";
import { withPendingDefaultStages } from "./defaultStages";
import { queryKeys } from "./keys";
import type { Me } from "./me";
import { apiOf } from "./scope";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Query options shared by the hooks and the code that loads data before a page renders. */

export const meQuery = queryOptions<Me | null>({
  queryKey: queryKeys.auth,
  queryFn: loadMe,
  retry: false,
  // A missing server is tried again in the background; a 401 is final and goes to login.
  refetchInterval: recoverInterval,
  staleTime: 30_000,
});

export const boardsQuery = (query?: BoardListQuery) =>
  queryOptions({
    queryKey: queryKeys.boards(query),
    queryFn: ({ client }) => apiOf(client).boards.list(query),
  });

export const settingsQuery = queryOptions({
  queryKey: queryKeys.settings,
  queryFn: async ({ client }) => withPendingDefaultStages(client, await apiOf(client).settings.get()),
});

export const homeQuery = queryOptions({
  queryKey: queryKeys.home(),
  queryFn: ({ client }) => apiOf(client).home.get(),
});

export const agentChangesQuery = queryOptions({
  queryKey: queryKeys.agentChanges,
  queryFn: ({ client }) => apiOf(client).agentChanges.list(),
});

/** A board, starting from its row in the boards list, which has the same fields. */
export function boardQuery(qc: QueryClient, id: string) {
  const list = () => qc.getQueryState<BoardListResult>(queryKeys.boards());
  return queryOptions({
    queryKey: queryKeys.board(id),
    queryFn: ({ client }) => apiOf(client).boards.get(id),
    refetchInterval: recoverInterval,
    initialData: (): Board | undefined =>
      list()?.data?.find((b) => b.id === id || b.key.toUpperCase() === id.toUpperCase()),
    initialDataUpdatedAt: () => (list()?.isInvalidated ? 0 : list()?.dataUpdatedAt),
  });
}

export const cardsQuery = (boardId: string, query: BoardCardsQuery) =>
  queryOptions({
    queryKey: queryKeys.boardCards(boardId, query),
    queryFn: ({ client }) => apiOf(client).boards.cards(boardId, query),
  });

export const stagesQuery = (boardId: string) =>
  queryOptions({
    queryKey: queryKeys.stages(boardId),
    queryFn: ({ client }) => apiOf(client).stages.list(boardId),
  });

export const labelsQuery = (boardId: string) =>
  queryOptions({
    queryKey: queryKeys.labels(boardId),
    queryFn: ({ client }) => apiOf(client).labels.list(boardId),
  });

export const propertiesQuery = (boardId: string) =>
  queryOptions({
    queryKey: queryKeys.properties(boardId),
    queryFn: ({ client }) => apiOf(client).properties.list(boardId),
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
    queryFn: ({ client }) => apiOf(client).tasks.get(idOrKey),
    initialData: () => loaded()?.data,
    initialDataUpdatedAt: () => (loaded()?.isInvalidated ? 0 : loaded()?.dataUpdatedAt),
  });
}

export const subtasksQuery = (idOrKey: string) =>
  queryOptions({
    queryKey: queryKeys.taskSubtasks(idOrKey),
    queryFn: ({ client }) => apiOf(client).tasks.subtasks(idOrKey),
  });

/** Every open task of one person, however many pages that takes. */
export const openTasksQuery = (userId: string) =>
  queryOptions({
    queryKey: queryKeys.openTasksOf(userId),
    queryFn: ({ client }) => fetchAllOpenTasks(userId, (query) => apiOf(client).tasks.list(query)),
  });

export const calendarQuery = (query: CalendarQuery) =>
  queryOptions({
    queryKey: queryKeys.calendar(query),
    queryFn: ({ client }) => apiOf(client).calendar.list(query),
  });

// ---------------------------------------------------------------------------
// Loading a page's data ahead of its components. Nothing here waits or throws: the hooks pick up the
// same queries, finished or not, and fresh ones aren't requested again.
// ---------------------------------------------------------------------------

export function preloadHome(qc: QueryClient): void {
  void qc.prefetchQuery(boardsQuery());
  void qc.prefetchQuery(settingsQuery);
  void qc.prefetchQuery(homeQuery);
  void qc.prefetchQuery(agentChangesQuery);
}

/** `idOrKey` is the board as the URL names it; the caches of its cards and labels use its id. */
export function preloadBoard(qc: QueryClient, idOrKey: string, search: Record<string, unknown>): void {
  void qc.prefetchQuery(boardsQuery());
  const settingsLoaded = qc.prefetchQuery(settingsQuery);
  const boardLoaded = qc.prefetchQuery(boardQuery(qc, idOrKey));
  const loadContents = () => {
    const id =
      qc.getQueryData<Board>(queryKeys.board(idOrKey))?.id ?? (UUID.test(idOrKey) ? idOrKey : undefined);
    if (!id) return false;
    const settings = qc.getQueryData<Settings>(queryKeys.settings);
    const tz = safeTimezone(settings?.personal.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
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
}

export function preloadCalendar(qc: QueryClient, month: string | undefined): void {
  void qc.prefetchQuery(boardsQuery());
  void qc.prefetchQuery(settingsQuery);
  const settings = qc.getQueryData<Settings>(queryKeys.settings);
  const { from, to } = buildMondayMonthGrid(
    month ?? dayKey(new Date(), safeTimezone(settings?.personal.timezone)).slice(0, 7),
  );
  void qc.prefetchQuery(calendarQuery({ from, to }));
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
