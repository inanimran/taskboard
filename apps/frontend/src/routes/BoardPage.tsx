import { useParams } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBoardCardsView, useBoardLabels, useBoardStages } from "../api/board-hooks";
import { errorMessage, isApiError } from "../api/client";
import {
  useBoard,
  useBoardProperties,
  useBoards,
  useMe,
  useMultiUser,
  useSettings,
  useUsers,
} from "../api/hooks";
import { TopBarActions, TopBarRow, useTopBar } from "../components/AppShell";
import { BoardHeader, ViewSwitch } from "../components/board/BoardHeader";
import { BoardLoading } from "../components/board/BoardLoading";
import { BAR_BUTTON, BoardFilterButton, BoardFilterChips } from "../components/board/BoardToolbar";
import { boardFilterDefs } from "../components/board/filterDefs";
import { cardsQueryFor, clientCardFilter, filterCards, usableSearch } from "../components/board/filters";
import { KanbanBoard } from "../components/board/KanbanBoard";
import { ListView } from "../components/board/ListView";
import { PropertiesDialog } from "../components/board/PropertiesDialog";
import {
  activeFilterCount,
  type BoardFilters,
  type BoardSort,
  EMPTY_FILTERS,
  useBoardSearch,
} from "../components/board/search";
import { useNow } from "../components/board/useNow";
import { useTextFilter } from "../components/board/useTextFilter";
import { NewTaskDialog } from "../components/NewTaskDialog";
import { BoardNotFound } from "../components/states/BoardNotFound";
import { PageState } from "../components/states/PageState";
import { ServerAway } from "../components/states/ServerAway";
import { type DueOptions, dayKey, safeTimezone, timeFormatOf } from "../lib/date";
import { useHotkey } from "../lib/hotkeys";
import { Button, useToast } from "../ui";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function BoardPage() {
  const { boardId: boardParam } = useParams({ strict: false }) as { boardId: string };
  const { data: boards } = useBoards();
  const {
    data: fetchedBoard,
    isLoading: boardLoading,
    error: boardError,
    refetch: refetchBoard,
  } = useBoard(boardParam);
  const board =
    fetchedBoard ??
    boards?.find((b) => b.id === boardParam || b.key.toUpperCase() === boardParam.toUpperCase());
  // Cache keys use the board's id even when the URL names it by key, so mutations can invalidate them.
  // The id is usually known without the board itself, so cards and labels load alongside it.
  const boardId = board?.id ?? (UUID.test(boardParam) ? boardParam : "");
  const { data: stages = [] } = useBoardStages(boardId);
  const stageNames = useMemo(() => stages.map((stage) => stage.name), [stages]);
  const { view, filters: urlFilters, sort, update, openTask } = useBoardSearch();
  const scrollByViewRef = useRef<Map<string, { mainTop: number; boardLeft: number }>>(new Map());
  const lastBoardIdRef = useRef(boardId);
  const { data: settings } = useSettings();
  const multiUser = useMultiUser();
  const { data: users = [] } = useUsers();
  const { data: me } = useMe();
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const pageRef = useRef<HTMLDivElement>(null);

  useTopBar(board?.name ?? "Board");
  const { toast } = useToast();
  const notifiedRefreshRef = useRef<string | null>(null);

  const timeZone = safeTimezone(
    settings?.personal.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const now = useNow();
  const dueOpts = useMemo<DueOptions>(() => ({ tz: timeZone, timeFormat, now }), [timeZone, timeFormat, now]);
  const today = dayKey(now, timeZone);

  const propertiesQuery = useBoardProperties(boardId);
  const { data: properties = [], refetch: refetchProperties } = propertiesQuery;
  // A list kept from an earlier visit may miss a new property or still have a deleted one, so it only
  // counts from the server's next answer on. A failed or paused request says nothing.
  const knownForRef = useRef("");
  if (boardId && propertiesQuery.isSuccess && !propertiesQuery.isStale) knownForRef.current = boardId;
  const propertiesKnown = boardId !== "" && knownForRef.current === boardId;
  const usable = useMemo(
    () => usableSearch(urlFilters, sort, propertiesKnown ? propertiesQuery.data : undefined),
    [urlFilters, sort, propertiesKnown, propertiesQuery.data],
  );
  const { filters: queryFilters, sort: querySort, drop } = usable;
  const filterProperty = properties.find((property) => property.id === queryFilters.prop) ?? null;
  const usesProperty = Boolean(urlFilters.prop || sort);

  // A stale or invalid property filter or sort left in the URL must not break the board.
  useEffect(() => {
    if (drop) update(drop, { replace: true });
  }, [drop, update]);

  // The query only changes with the menus or the day, not with the text or every tick of `now`.
  const freshQuery = cardsQueryFor(queryFilters, today, view, querySort);
  const queryId = JSON.stringify(freshQuery);
  // biome-ignore lint/correctness/useExhaustiveDependencies: queryId stands for the query's content
  const cardsQueryParams = useMemo(() => freshQuery, [queryId]);
  const cardsQuery = useBoardCardsView(boardId, cardsQueryParams, {
    // Without an answer the server has to judge the filter itself.
    enabled: !usesProperty || propertiesKnown || !propertiesQuery.isFetching,
  });
  const { data: labels = [] } = useBoardLabels(boardId);
  const cards = cardsQuery.data;

  const commitText = useCallback((q: string) => update({ q }), [update]);
  const { text, setText, deferredText, notesIds, searchingNotes } = useTextFilter({
    boardId,
    query: cardsQueryParams,
    urlText: urlFilters.q,
    onCommit: commitText,
  });
  const typedFilters = useMemo(() => ({ ...urlFilters, q: text }), [urlFilters, text]);
  const filters = useMemo(() => ({ ...urlFilters, q: deferredText }), [urlFilters, deferredText]);
  const cardFilter = useMemo(
    () => clientCardFilter(filters, dueOpts, notesIds, properties),
    [filters, dueOpts, notesIds, properties],
  );
  const filtered = activeFilterCount(filters) > 0;
  const filterKey = `${queryId} ${filters.q} ${notesIds ? notesIds.size : ""}`;

  const onFiltersChange = useCallback((patch: Partial<BoardFilters>) => update(patch), [update]);
  const onSortChange = useCallback(
    (next: BoardSort | null) => update({ sortProp: next?.prop ?? null, sortDir: next?.dir ?? "asc" }),
    [update],
  );

  const changeView = useCallback(
    (next: "board" | "list") => {
      const main = pageRef.current?.closest("main");
      const scroller = pageRef.current?.querySelector<HTMLElement>("[data-kanban-scroller]");
      scrollByViewRef.current.set(view, {
        mainTop: main?.scrollTop ?? 0,
        boardLeft: scroller?.scrollLeft ?? 0,
      });
      update({ view: next });
    },
    [view, update],
  );

  useLayoutEffect(() => {
    if (lastBoardIdRef.current !== boardId) {
      lastBoardIdRef.current = boardId;
      scrollByViewRef.current.clear();
      return;
    }
    const saved = scrollByViewRef.current.get(view);
    if (!saved) return;
    const main = pageRef.current?.closest("main");
    if (main) main.scrollTop = saved.mainTop;
    const scroller = pageRef.current?.querySelector<HTMLElement>("[data-kanban-scroller]");
    if (scroller) scroller.scrollLeft = saved.boardLeft;
  }, [view, boardId]);

  const shown = useMemo(
    () => cards?.columns.reduce((sum, col) => sum + filterCards(col.tasks, cardFilter).length, 0) ?? 0,
    [cards, cardFilter],
  );
  const hasDependencies = useMemo(
    () =>
      Boolean(
        cards?.columns.some((col) =>
          col.tasks.some(
            (task) => task.openDependencies > 0 || task.dependsOn.length > 0 || task.requiredBy.length > 0,
          ),
        ),
      ),
    [cards],
  );
  const hasQuestions = useMemo(
    () => Boolean(cards?.columns.some((col) => col.tasks.some((task) => task.needsYou))),
    [cards],
  );
  const boardAssigneeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const column of cards?.columns ?? []) {
      for (const task of column.tasks) {
        if (task.assigneeId) ids.add(task.assigneeId);
      }
    }
    return [...ids];
  }, [cards]);
  const filterDefs = useMemo(
    () =>
      boardFilterDefs({
        filters: urlFilters,
        labels,
        properties,
        hasDependencies,
        hasQuestions,
        multiUser,
        users,
        me: me?.user ? { id: me.user.id, username: me.user.username } : null,
        boardAssigneeIds,
      }),
    [
      urlFilters,
      labels,
      properties,
      hasDependencies,
      hasQuestions,
      multiUser,
      users,
      me?.user,
      boardAssigneeIds,
    ],
  );
  const clearFilters = () => {
    setText("");
    update(EMPTY_FILTERS);
    pageRef.current?.focus({ preventScroll: true });
  };
  const openCount = boards?.find((b) => b.id === boardId)?.openCount;

  useHotkey("v", () => changeView(view === "board" ? "list" : "board"), {
    description: "Switch between board and list",
    group: "Board",
  });
  useHotkey(
    "c",
    () => {
      pageRef.current?.querySelector<HTMLElement>("[data-quick-add-open]")?.click();
    },
    { description: "Add a task to the first stage", group: "Board" },
  );
  useHotkey("f", () => setFilterOpen(true), { description: "Filter tasks", group: "Board" });
  useHotkey("/", () => setFilterOpen(true), { description: "Filter by text", group: "Board" });

  const refreshFailure = (error: unknown) =>
    isApiError(error) && error.status !== 0 && error.status !== 401 && error.status !== 404 ? error : null;
  // The property may have been deleted unnoticed, for example while offline. Look before saying anything.
  const cardsRefused = usesProperty && isApiError(cardsQuery.error) && cardsQuery.error.status === 400;
  const refusedAt = cardsRefused ? cardsQuery.errorUpdatedAt : 0;
  const checkingProperties =
    cardsRefused && propertiesQuery.dataUpdatedAt < refusedAt && !propertiesQuery.isError;
  useEffect(() => {
    if (refusedAt) void refetchProperties();
  }, [refusedAt, refetchProperties]);
  const refreshError =
    refreshFailure(boardError) ?? (checkingProperties ? null : refreshFailure(cardsQuery.error));
  const refetchCards = cardsQuery.refetch;

  useEffect(() => {
    if (!refreshError || !board || !cards) {
      notifiedRefreshRef.current = null;
      return;
    }
    const signature = `${refreshError.status}:${refreshError.code}:${refreshError.message}`;
    if (notifiedRefreshRef.current === signature) return;
    notifiedRefreshRef.current = signature;
    toast({
      title: "Could not refresh this board",
      description: errorMessage(refreshError),
      variant: "danger",
      action: {
        label: "Try again",
        onClick: () => {
          void refetchBoard();
          void refetchCards();
        },
      },
    });
  }, [refreshError, board, cards, toast, refetchBoard, refetchCards]);

  if (boardLoading && !board) {
    return (
      <div className="-mt-2" aria-busy="true">
        <span className="sr-only">Loading board…</span>
        <BoardLoading stageNames={stageNames} />
      </div>
    );
  }

  const boardMissing = isApiError(boardError) && boardError.status === 404;
  if (boardError && !board && !boardMissing) {
    return <ServerAway onRetry={() => void refetchBoard()} />;
  }

  if (boardMissing || !board) {
    return <BoardNotFound />;
  }

  const filterMenu = { filters: typedFilters, defs: filterDefs, properties, onChange: onFiltersChange };

  return (
    <div
      ref={pageRef}
      tabIndex={-1}
      className="-mt-2 -mb-3 flex h-[calc(100%+20px)] min-h-0 flex-col outline-none"
    >
      <BoardHeader
        board={board}
        openCount={openCount}
        status={urlFilters.status}
        onStatusChange={(status) => update({ status })}
        onOpenProperties={() => setPropertiesOpen(true)}
      />
      <TopBarActions>
        <BoardFilterButton
          {...filterMenu}
          open={filterOpen}
          onOpenChange={setFilterOpen}
          onTextChange={setText}
        />
        <ViewSwitch view={view} onChange={changeView} />
        <Button
          variant="primary"
          aria-label="New task"
          className={`${BAR_BUTTON} pointer-coarse:relative pointer-coarse:mx-1 pointer-coarse:border-0 pointer-coarse:bg-transparent pointer-coarse:hover:bg-transparent pointer-coarse:before:absolute pointer-coarse:before:inset-1 pointer-coarse:before:rounded-[var(--radius-md)] pointer-coarse:before:bg-accent-solid pointer-coarse:hover:before:bg-accent-solid-hover pointer-coarse:[&>span]:relative pointer-coarse:[&>span]:z-10 pointer-coarse:[&>svg]:relative pointer-coarse:[&>svg]:z-10`}
          onClick={() => setNewTaskOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden @min-[700px]/bar:inline">New task</span>
        </Button>
      </TopBarActions>
      <TopBarRow>
        <BoardFilterChips
          {...filterMenu}
          shown={shown}
          onTextChange={setText}
          onEditText={() => setFilterOpen(true)}
          onClear={clearFilters}
        />
      </TopBarRow>

      {cardsQuery.isError && !cards && !checkingProperties ? (
        <PageState
          title="Could not load the tasks"
          description={errorMessage(cardsQuery.error)}
          action={
            <Button variant="primary" onClick={() => void cardsQuery.refetch()}>
              Try again
            </Button>
          }
        />
      ) : !cards ? (
        <BoardLoading stageNames={stageNames} />
      ) : view === "board" ? (
        <div className="-mx-5 min-h-0 flex-1">
          <KanbanBoard
            boardId={board.id}
            cards={cards}
            cardsQueryKey={cardsQuery.queryKey}
            cardFilter={cardFilter}
            filtered={filtered}
            filterKey={filterKey}
            filterProperty={filterProperty}
            dueOpts={dueOpts}
            onOpenTask={openTask}
          />
        </div>
      ) : (
        <ListView
          boardId={board.id}
          cards={cards}
          cardFilter={cardFilter}
          filtered={filtered}
          filterKey={filterKey}
          searching={searchingNotes}
          dueOpts={dueOpts}
          properties={properties}
          sort={querySort}
          onSortChange={onSortChange}
          onManageProperties={() => setPropertiesOpen(true)}
          onOpenTask={openTask}
        />
      )}

      <NewTaskDialog open={newTaskOpen} onOpenChange={setNewTaskOpen} defaultBoardId={board.id} />
      <PropertiesDialog
        boardId={board.id}
        boardName={board.name}
        open={propertiesOpen}
        onOpenChange={setPropertiesOpen}
      />
    </div>
  );
}
