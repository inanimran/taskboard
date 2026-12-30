import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { BoardCards, BoardProperty, Task, TaskMove } from "@taskboard/client";
import { ArrowDown, ArrowUp, ChevronRight, MoreHorizontal } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorMessage } from "../../api/client";
import { useMoveTask, useMultiUser } from "../../api/hooks";
import { useReorderProperties, useUpdateProperty } from "../../api/hooks/properties";
import { subtasksQuery } from "../../api/queries";
import { offSuffix } from "../../lib/assigning";
import { cn } from "../../lib/cn";
import { type DueOptions, formatDue } from "../../lib/date";
import { useHotkey } from "../../lib/hotkeys";
import { idColumnPixels, idColumnWidth } from "../../lib/idColumn";
import { LIST_INDENT, listLayout, stackedRowEstimate, stackedRowHasMeta } from "../../lib/listLayout";
import type { Entry, SettledView } from "../../lib/settling";
import { type Direction, restoreRowFocus, useKeptFocus, useTaskSurface } from "../../lib/taskFocus";
import { ariaKeysFor } from "../../lib/taskKeys";
import { listOpenKey, onTaskStorageCleared } from "../../lib/taskStorage";
import { useCoarsePointer, useViewportWidth } from "../../lib/useMediaQuery";
import { useSettling } from "../../lib/useSettling";
import { useTaskActions } from "../../lib/useTaskActions";
import { useStableTaskCompletion } from "../../lib/useTaskCompletion";
import { useScope } from "../../lib/workspace";
import {
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useToast,
} from "../../ui";
import { PILL_CLASS } from "../../ui/Badge";
import { Avatar } from "../Avatar";
import { StageCompleteButton, StageIcon, type TaskStage } from "../StageIcon";
import { PageState } from "../states/PageState";
import { TaskMenu, type TaskMenuKind } from "../task-keys/TaskMenu";
import { BulkBar } from "./BulkBar";
import { DependencyPill } from "./DependencyPill";
import { type CardFilter, filterCards, sortTasksByProperty } from "./filters";
import { ListPropertyCell, propertyColumnAlign, propertyColumnPixels } from "./ListPropertyCell";
import { buildListRows, type ListRowNode } from "./listRows";
import { QuickAdd, QuickAddButton, QuickAddLine, useQuickAddSlot } from "./QuickAdd";
import type { BoardSort } from "./search";
import { AgentChangedMark, DueChip, NeedsYouPill, PriorityIcon, SubtaskProgressButton } from "./TaskMeta";
import { useUndoToast } from "./undo";
import { useReducedMotion } from "./useReducedMotion";

/** Groups with more rows than this render through the virtualized window. */
const VIRTUALIZE_AFTER = 30;
const ROW_HEIGHT = 32;
const NEST_INDENT = LIST_INDENT;
const NEST_ANIMATION_MS = 150;

/** Widths the header and the rows share, so a column name always stands over its values. */
const COLUMN = {
  select: "w-4 shrink-0 pointer-coarse:w-10 pointer-coarse:justify-center",
  chevron: "hidden w-4 shrink-0 sm:flex pointer-coarse:w-10 pointer-coarse:justify-center",
  stage: "w-6 shrink-0 pointer-coarse:w-10 pointer-coarse:justify-center",
  id: "hidden min-w-[var(--id-column,64px)] shrink-0 whitespace-nowrap sm:block",
  title: "@container/title flex min-w-0 flex-1 items-center gap-2",
  marks: "flex w-10 shrink-0 items-center justify-end gap-2 pointer-coarse:w-18",
  assignee: "flex w-6 shrink-0 items-center justify-center pointer-coarse:w-10",
  due: "flex shrink-0 items-center",
  labels: "hidden min-w-0 shrink-0 items-center gap-1.5 overflow-hidden @min-[720px]/list:flex",
};
/** Up to this many letters a title is shorter than the width that longer ones always keep. */
const SHORT_TITLE = 12;

/**
 * What gives way when the title's column gets narrow, so the title keeps its 96px: first the pills lose
 * their words, then the one for dependencies goes. The more a row has, the sooner. Property columns never
 * take from the title; the page scrolls sideways for them.
 */
function foldMarks({ progress, needsYou, openDependencies }: Task): {
  needsYou?: string;
  dependency?: string;
  dependencyName?: string;
} {
  const hasSubtasks = progress.total > 0;
  if (openDependencies === 0) {
    return { needsYou: hasSubtasks ? "@max-[240px]/title:sr-only" : "@max-[192px]/title:sr-only" };
  }
  if (!needsYou) {
    return hasSubtasks
      ? { dependencyName: "@max-[240px]/title:sr-only", dependency: "@max-[184px]/title:sr-only" }
      : { dependencyName: "@max-[192px]/title:sr-only", dependency: "@max-[136px]/title:sr-only" };
  }
  return hasSubtasks
    ? {
        needsYou: "@max-[320px]/title:sr-only",
        dependencyName: "@max-[272px]/title:sr-only",
        dependency: "@max-[216px]/title:sr-only",
      }
    : {
        needsYou: "@max-[272px]/title:sr-only",
        dependencyName: "@max-[216px]/title:sr-only",
        dependency: "@max-[168px]/title:sr-only",
      };
}

const ROW_LINE = "flex items-center gap-1.5 px-2 sm:gap-2 pointer-coarse:gap-0 pointer-coarse:px-1";

/** Scrolls the page up or down until the row is clear of the sticky header; never sideways. */
function revealRow(row: HTMLElement) {
  const scroller = row.closest("main");
  if (!scroller) return;
  const view = scroller.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  const above = rect.top - (view.top + (rect.height || ROW_HEIGHT));
  const below = rect.bottom - view.bottom;
  if (above < 0) scroller.scrollTop += above;
  else if (below > 0) scroller.scrollTop += below;
}

type Group = {
  key: string;
  stageId: string | null;
  name: string;
  color: string | null;
  tasks: Task[];
  topPosition?: number;
  stage: TaskStage | null;
};

type PinnedEdit = { taskId: string; baseline: Task; latest: Task };

export interface ListViewProps {
  boardId: string;
  cards: BoardCards;
  /** Filtering the server didn't do; null shows every card it returned. */
  cardFilter: CardFilter | null;
  filtered: boolean;
  /** Changes with the filters and the sort: what they hide, show or reorder doesn't move. */
  filterKey: string;
  /** Notes matches are still on their way, so an empty list isn't final. */
  searching: boolean;
  dueOpts: DueOptions;
  properties: BoardProperty[];
  sort: BoardSort | null;
  onSortChange: (sort: BoardSort | null) => void;
  onManageProperties: () => void;
  onOpenTask: (identifier: string) => void;
}

const compareText = (a: string | null | undefined, b: string | null | undefined) => {
  const left = a ?? "";
  const right = b ?? "";
  return left < right ? -1 : left > right ? 1 : 0;
};

const compareDefaultOrder = (a: Task, b: Task) =>
  a.position - b.position || compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id);

function removeId(prev: Set<string>, id: string): Set<string> {
  if (!prev.has(id)) return prev;
  const next = new Set(prev);
  next.delete(id);
  return next;
}

function readOpenIds(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function writeOpenIds(key: string, ids: ReadonlySet<string>): void {
  try {
    if (ids.size === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // Storage may be unavailable (private mode); the open state then only lives in memory.
  }
}

export const ListView = memo(function ListView({
  boardId,
  cards,
  cardFilter,
  filtered,
  filterKey,
  searching,
  dueOpts,
  properties,
  sort,
  onSortChange,
  onManageProperties,
  onOpenTask,
}: ListViewProps) {
  const listProps = useMemo(() => properties.filter((property) => property.showInList), [properties]);
  const hasProps = listProps.length > 0;
  const multiUser = useMultiUser();
  const updateProperty = useUpdateProperty();
  const { toast } = useToast();
  const undoToast = useUndoToast();
  const taskActions = useTaskActions();
  const [cellMenu, setCellMenu] = useState<{
    kind: TaskMenuKind;
    task: Task;
    rect: DOMRect;
  } | null>(null);
  const openCellMenu = useCallback((kind: TaskMenuKind, task: Task, el: HTMLElement) => {
    setCellMenu({ kind, task, rect: el.getBoundingClientRect() });
  }, []);
  const hideProperty = useCallback(
    (property: BoardProperty) => {
      void updateProperty
        .mutateAsync({ id: property.id, boardId, patch: { showInList: false } })
        .then(() => {
          undoToast({
            title: `Hid ${property.name} from list`,
            undoMessage: `${property.name} is back in the list`,
            undo: () =>
              updateProperty
                .mutateAsync({ id: property.id, boardId, patch: { showInList: true } })
                .then(() => undefined),
          });
        })
        .catch((error: unknown) => {
          toast({
            title: "Could not hide the property",
            description: errorMessage(error, "Failed to update the property."),
            variant: "danger",
            group: {
              key: "failed:property",
              title: (count) => `Could not update ${count} properties`,
            },
          });
        });
    },
    [boardId, toast, undoToast, updateProperty],
  );
  const sortProperty = useMemo(
    () => (sort ? (properties.find((property) => property.id === sort.prop) ?? null) : null),
    [properties, sort],
  );

  // Rows whose cell editor is open keep their place and stay visible even if a filter or sort
  // would move them, so the row never jumps under the pointer while you're still editing it.
  const pinnedRef = useRef(new Map<string, PinnedEdit>());
  const [editingTaskIds, setEditingTaskIds] = useState<Set<string>>(() => new Set());
  const onCellEditingChange = useCallback((task: Task, key: string, open: boolean) => {
    if (open) {
      pinnedRef.current.set(key, { taskId: task.id, baseline: task, latest: task });
    } else {
      pinnedRef.current.delete(key);
    }
    const ids = new Set<string>();
    for (const entry of pinnedRef.current.values()) ids.add(entry.taskId);
    setEditingTaskIds((prev) =>
      prev.size === ids.size && [...ids].every((id) => prev.has(id)) ? prev : ids,
    );
  }, []);

  const pinnedByTask = useMemo(() => {
    const pinned = new Map<string, { baseline: Task; latest: Task }>();
    if (editingTaskIds.size === 0) return pinned;
    const tasksById = new Map<string, Task>();
    for (const col of cards.columns) for (const task of col.tasks) tasksById.set(task.id, task);
    for (const entry of pinnedRef.current.values()) {
      const current = tasksById.get(entry.taskId);
      if (current) entry.latest = current;
      if (!pinned.has(entry.taskId)) {
        pinned.set(entry.taskId, { baseline: entry.baseline, latest: entry.latest });
      }
    }
    return pinned;
  }, [cards, editingTaskIds]);

  const groups: Group[] = useMemo(() => {
    const sortProp = sort && sortProperty ? sortProperty : null;
    const getValue = sortProp
      ? (task: Task) => {
          const pin = pinnedByTask.get(task.id);
          return pin ? pin.baseline.properties?.[sortProp.id] : task.properties?.[sortProp.id];
        }
      : undefined;
    const staged = cards.columns.filter((col) => col.stageId);
    return cards.columns.map((col) => {
      const stageIndex = col.stageId ? staged.indexOf(col) : -1;
      const tasks = filterCards(col.tasks, cardFilter);
      const extras: Task[] = [];
      if (pinnedByTask.size > 0) {
        const shown = new Set(tasks.map((task) => task.id));
        for (const pin of pinnedByTask.values()) {
          if ((pin.latest.stageId ?? null) !== col.stageId) continue;
          if (shown.has(pin.latest.id)) continue;
          extras.push(pin.latest);
        }
      }
      let nextTasks: Task[];
      if (sortProp && sort) {
        const combined = extras.length ? [...tasks, ...extras] : tasks;
        nextTasks = sortTasksByProperty(combined, sortProp, sort.dir, { getValue });
      } else if (extras.length) {
        nextTasks = [...tasks];
        for (const extra of extras) {
          let index = nextTasks.findIndex((task) => compareDefaultOrder(extra, task) < 0);
          if (index < 0) index = nextTasks.length;
          nextTasks.splice(index, 0, extra);
        }
      } else {
        nextTasks = tasks;
      }
      const name = col.name ?? "No stage";
      return {
        key: col.stageId ?? "__none__",
        stageId: col.stageId,
        name,
        color: col.color,
        tasks: nextTasks,
        topPosition: col.tasks[0] ? col.tasks[0].position - 1000 : undefined,
        stage:
          col.stageId && stageIndex >= 0
            ? { index: stageIndex, count: staged.length, color: col.color, name }
            : null,
      };
    });
  }, [cards, cardFilter, pinnedByTask, sort, sortProperty]);

  const reducedMotion = useReducedMotion();
  const qc = useQueryClient();
  const openKey = listOpenKey(useScope().key, boardId);
  const [openIds, setOpenIds] = useState<Set<string>>(() => readOpenIds(openKey));
  const [closingIds, setClosingIds] = useState<Set<string>>(() => new Set());
  const [openingIds, setOpeningIds] = useState<Set<string>>(() => new Set());
  const openIdsRef = useRef(openIds);
  openIdsRef.current = openIds;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const timersRef = useRef(new Map<string, number>());
  const loadedBoardRef = useRef(boardId);
  const skipSaveRef = useRef(false);

  useEffect(() => {
    if (loadedBoardRef.current === boardId) return;
    loadedBoardRef.current = boardId;
    skipSaveRef.current = true;
    setOpenIds(readOpenIds(openKey));
    setClosingIds(new Set());
    setOpeningIds(new Set());
  }, [boardId, openKey]);

  useEffect(() => {
    if (skipSaveRef.current) {
      skipSaveRef.current = false;
      return;
    }
    writeOpenIds(openKey, openIds);
  }, [openKey, openIds]);

  useEffect(
    () =>
      onTaskStorageCleared(() => {
        setOpenIds(new Set());
        setClosingIds(new Set());
        setOpeningIds(new Set());
      }),
    [],
  );

  useEffect(
    () => () => {
      for (const timer of timersRef.current.values()) window.clearTimeout(timer);
      timersRef.current.clear();
    },
    [],
  );

  const cancelTimer = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const scheduleTimer = useCallback(
    (id: string, run: () => void) => {
      cancelTimer(id);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        run();
      }, NEST_ANIMATION_MS);
      timersRef.current.set(id, timer);
    },
    [cancelTimer],
  );

  const toggleOpen = useCallback(
    (task: Task) => {
      const id = task.id;
      if (openIdsRef.current.has(id)) {
        cancelTimer(id);
        setOpenIds((prev) => removeId(prev, id));
        setOpeningIds((prev) => removeId(prev, id));
        if (reducedMotionRef.current) {
          setClosingIds((prev) => removeId(prev, id));
          return;
        }
        setClosingIds((prev) => new Set(prev).add(id));
        scheduleTimer(id, () => setClosingIds((prev) => removeId(prev, id)));
      } else {
        cancelTimer(id);
        setClosingIds((prev) => removeId(prev, id));
        setOpenIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
        if (!reducedMotionRef.current) {
          setOpeningIds((prev) => new Set(prev).add(id));
          scheduleTimer(id, () => setOpeningIds((prev) => removeId(prev, id)));
        }
      }
    },
    [cancelTimer, scheduleTimer],
  );

  const preloadSubtasks = useCallback(
    (task: Task) => {
      if (task.progress.total <= 0) return;
      if (qc.getQueryData(subtasksQuery(task.id).queryKey) !== undefined) return;
      void qc.prefetchQuery({ ...subtasksQuery(task.id), staleTime: 30_000 });
    },
    [qc],
  );

  const loadingIds = useMemo(() => [...new Set([...openIds, ...closingIds])], [openIds, closingIds]);
  const subtaskResults = useQueries({
    queries: loadingIds.map((id) => ({ ...subtasksQuery(id), staleTime: 30_000 })),
  });
  const subtaskMapRef = useRef(new Map<string, Task[]>());
  const nextSubtaskMap = new Map<string, Task[]>();
  loadingIds.forEach((id, index) => {
    const data = subtaskResults[index]?.data;
    if (data) nextSubtaskMap.set(id, data);
  });
  let sameSubtaskMap = nextSubtaskMap.size === subtaskMapRef.current.size;
  if (sameSubtaskMap) {
    for (const [id, data] of nextSubtaskMap) {
      if (subtaskMapRef.current.get(id) !== data) {
        sameSubtaskMap = false;
        break;
      }
    }
  }
  if (!sameSubtaskMap) subtaskMapRef.current = nextSubtaskMap;
  const subtasksById = subtaskMapRef.current;

  const sortSubtasks = useMemo(() => {
    const sortProp = sort && sortProperty ? sortProperty : null;
    if (!sortProp || !sort) return undefined;
    return (tasks: readonly Task[]) => sortTasksByProperty([...tasks], sortProp, sort.dir);
  }, [sort, sortProperty]);

  // Main tasks per stage and subtasks per parent, with those that are still on their way out.
  const lists = useMemo(() => {
    const byKey: Record<string, readonly Task[]> = {};
    for (const group of groups) byKey[group.key] = group.tasks;
    for (const [id, tasks] of subtasksById) byKey[subtasksKey(id)] = tasks;
    return byKey;
  }, [groups, subtasksById]);
  const settled = useSettling<Task>(lists, { resetKey: `${boardId} ${filterKey}` });

  const builtRows = useMemo(() => {
    const itemsOf = (key: string) => settled.shown[key]?.map((entry) => entry.item);
    const map = new Map<string, ListRowView[]>();
    for (const group of groups) {
      const rows = buildListRows({
        tasks: itemsOf(group.key) ?? group.tasks,
        subtasksOf: (id) => itemsOf(subtasksKey(id)),
        expandedIds: openIds,
        closingIds,
        openingIds,
        filter: cardFilter,
        sort: sortSubtasks,
      });
      map.set(group.key, withStates(rows, group.key, settled));
    }
    return map;
  }, [groups, settled, openIds, closingIds, openingIds, cardFilter, sortSubtasks]);

  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkHeight, setBulkHeight] = useState<number | null>(null);
  const onBulkHeight = useCallback(
    (height: number | null) => setBulkHeight((prev) => (prev === height ? prev : height)),
    [],
  );
  const coarse = useCoarsePointer();
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const openTaskKey = useRouterState({
    select: (state) => (state.location.search as { task?: string } | undefined)?.task,
  });
  const anchorRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollers = useRef(new Map<string, (index: number) => void>());
  const viewportWidth = useViewportWidth();
  const [containerWidth, setContainerWidth] = useState(() => {
    if (typeof window === "undefined") return 1024;
    return document.querySelector("main")?.clientWidth ?? window.innerWidth;
  });
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /** Visible rows in display order, skipping collapsed groups and rows fading out. */
  const rows = useMemo(() => {
    const out: Task[] = [];
    for (const group of groups) {
      if (collapsed.has(group.key)) continue;
      for (const row of builtRows.get(group.key) ?? []) {
        if (!row.closing && !isGone(row)) out.push(row.task);
      }
    }
    return out;
  }, [groups, collapsed, builtRows]);
  const maxDepth = useMemo(() => {
    let depth = 0;
    for (const group of groups) {
      if (collapsed.has(group.key)) continue;
      for (const row of builtRows.get(group.key) ?? []) {
        if (!row.closing) depth = Math.max(depth, row.depth);
      }
    }
    return depth;
  }, [groups, collapsed, builtRows]);
  const rowIndex = useMemo(() => new Map(rows.map((task, index) => [task.id, index])), [rows]);
  const nodeById = useMemo(() => {
    const map = new Map<string, ListRowNode>();
    for (const list of builtRows.values()) {
      for (const row of list) if (!isGone(row)) map.set(row.task.id, row);
    }
    return map;
  }, [builtRows]);
  // The columns keep their widths until the last row that needs them has gone.
  const drawn = useMemo(
    () =>
      groups.flatMap((group) =>
        collapsed.has(group.key)
          ? []
          : (builtRows.get(group.key) ?? []).flatMap((row) => (row.closing ? [] : [row.task])),
      ),
    [groups, collapsed, builtRows],
  );
  const labelsWidth = useMemo(() => labelColumnWidth(drawn), [drawn]);
  const dueWidth = useMemo(() => dueColumnWidth(drawn, dueOpts), [drawn, dueOpts]);
  const idColumn = useMemo(() => idColumnWidth(drawn.map((task) => task.identifier)), [drawn]);
  const idWidth = useMemo(() => idColumnPixels(drawn.map((task) => task.identifier)), [drawn]);
  const propertyWidths = useMemo(
    () => listProps.map((property) => propertyColumnPixels(property.type)),
    [listProps],
  );
  const layout = useMemo(
    () =>
      listLayout({
        viewportWidth,
        containerWidth,
        hasCustomColumns: hasProps,
        propertyWidths,
        multiUser,
        coarse,
        dueWidth,
        labelsWidth,
        idWidth,
        maxDepth,
      }),
    [
      viewportWidth,
      containerWidth,
      hasProps,
      propertyWidths,
      multiUser,
      coarse,
      dueWidth,
      labelsWidth,
      idWidth,
      maxDepth,
    ],
  );

  // Selection only ever covers rows that are on screen; filtering or completing drops the rest.
  const visibleSelection = useMemo(() => rows.filter((t) => selected.has(t.id)), [rows, selected]);

  const focusRow = useCallback(
    (taskId: string) => {
      setFocusedId(taskId);
      const focusEl = () =>
        containerRef.current
          ?.querySelector<HTMLElement>(`[data-task-id="${taskId}"]:not([inert] *)`)
          ?.focus({ preventScroll: true });
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-task-id="${taskId}"]:not([inert] *)`,
      );
      if (el) {
        el.focus({ preventScroll: true });
        revealRow(el);
        return;
      }
      // The row may be outside a virtualized group's window: scroll it in, then focus it.
      for (const group of groups) {
        const index = (builtRows.get(group.key) ?? []).findIndex((row) => row.task.id === taskId);
        if (index >= 0) scrollers.current.get(group.key)?.(index);
      }
      requestAnimationFrame(() => requestAnimationFrame(focusEl));
    },
    [groups, builtRows],
  );

  const moveFocus = useCallback(
    (delta: number) => {
      if (rows.length === 0) return;
      const current = focusedId ? (rowIndex.get(focusedId) ?? -1) : -1;
      const next = Math.min(rows.length - 1, Math.max(0, current < 0 ? 0 : current + delta));
      const task = rows[next];
      if (task) focusRow(task.id);
    },
    [rows, rowIndex, focusedId, focusRow],
  );

  const toggleSelected = useCallback((taskId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    anchorRef.current = taskId;
  }, []);

  const selectRange = useCallback(
    (taskId: string) => {
      const anchor = anchorRef.current ?? taskId;
      const a = rowIndex.get(anchor) ?? rowIndex.get(taskId) ?? 0;
      const b = rowIndex.get(taskId) ?? 0;
      const [from, to] = a < b ? [a, b] : [b, a];
      setSelected((prev) => {
        const next = new Set(prev);
        for (const task of rows.slice(from, to + 1)) next.add(task.id);
        return next;
      });
    },
    [rowIndex, rows],
  );

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const kept = useKeptFocus(containerRef, {
    focusMissing: (id) => {
      if (!rowIndex.has(id)) return false;
      focusRow(id);
      return true;
    },
  });
  const moveTask = useMoveTask();
  /** Brings a row back into view after a reorder, also when a virtualized row has to mount first. */
  const revealMovedRef = useRef<(taskId: string) => void>(() => {});
  const pendingRevealRef = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: rerun after the reordered rows render
  useLayoutEffect(() => {
    const taskId = pendingRevealRef.current;
    if (!taskId) return;
    pendingRevealRef.current = null;
    revealMovedRef.current(taskId);
  }, [builtRows, groups, rows]);
  revealMovedRef.current = (taskId) => {
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-task-id="${taskId}"]:not([inert] *)`);
    if (el) {
      revealRow(el);
      return;
    }
    for (const group of groups) {
      const index = (builtRows.get(group.key) ?? []).findIndex((row) => row.task.id === taskId);
      if (index < 0) continue;
      scrollers.current.get(group.key)?.(index);
      requestAnimationFrame(() => {
        const next = containerRef.current?.querySelector<HTMLElement>(
          `[data-task-id="${taskId}"]:not([inert] *)`,
        );
        if (next) revealRow(next);
      });
      return;
    }
  };
  /** Shift with an arrow: to the next stage, or past the row above or below. */
  const moveRow = (id: string, direction: Direction): string | null => {
    const node = nodeById.get(id);
    if (!node) return null;
    const { task } = node;
    if (direction === "up" || direction === "down") {
      const step = direction === "down" ? 1 : -1;
      if (visibleSelection.length > 0) {
        const next = rows[(rowIndex.get(id) ?? 0) + step];
        if (next) {
          anchorRef.current ??= id;
          selectRange(next.id);
          focusRow(next.id);
        }
        return null;
      }
      // A sorted list has no order of its own to change.
      if (sort) return null;
      const siblings =
        node.depth === 0
          ? groups.find((group) => group.stageId === task.stageId)?.tasks
          : subtasksById.get(task.parentTaskId ?? "");
      const at = siblings?.findIndex((other) => other.id === id) ?? -1;
      const passed = siblings?.[at + step];
      if (!siblings || at < 0 || !passed) return null;
      const beyond = siblings[at + 2 * step];
      pendingRevealRef.current = id;
      void moveWith(task, {
        move: direction === "down" ? { afterId: passed.id } : { beforeId: passed.id },
        predictedPosition: beyond ? (passed.position + beyond.position) / 2 : passed.position + step * 1000,
      });
      return `${task.identifier} moved to position ${at + step + 1} of ${siblings.length}`;
    }
    const stages = groups.filter((group) => group.stageId);
    const at = stages.findIndex((group) => group.stageId === task.stageId);
    const target = stages[at + (direction === "right" ? 1 : -1)];
    if (node.depth > 0 || at < 0 || !target?.stageId) return null;
    setGroupCollapsed(target.key, false);
    // In at the near edge, the top of the next group or the end of the previous one, so it stays in view.
    const first = direction === "right" ? target.tasks[0] : undefined;
    void moveWith(task, {
      move: { stageId: target.stageId, ...(first ? { beforeId: first.id } : {}) },
      ...(first ? { predictedPosition: first.position - 1000 } : {}),
    });
    return `${task.identifier} moved to ${target.name}`;
  };
  const moveWith = (task: Task, change: { move: TaskMove; predictedPosition?: number }) =>
    moveTask.mutateAsync({ idOrKey: task.id, ...change }).catch((error: unknown) =>
      toast({
        title: `Could not move ${task.identifier}`,
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:move-task",
          title: (count) => `Could not move ${count} tasks`,
        },
      }),
    );
  useTaskSurface({
    place: "list",
    step: (direction) => moveFocus(direction === "down" ? 1 : -1),
    move: moveRow,
    select: toggleSelected,
    restoreFocus: kept.restore,
  });
  useHotkey("escape", clearSelection, {
    enabled: visibleSelection.length > 0,
    layer: "selection",
    description: "Clear selection",
    group: "List",
  });

  // Keep the roving focus target valid as rows come and go.
  useEffect(() => {
    if (focusedId && !rowIndex.has(focusedId)) setFocusedId(null);
  }, [focusedId, rowIndex]);

  // A task opened from a link (including a board URL with ?task=) should have its row in view once.
  const scrolledOpenTaskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openTaskKey) {
      scrolledOpenTaskRef.current = null;
      return;
    }
    if (scrolledOpenTaskRef.current === openTaskKey) return;
    const key = openTaskKey.toUpperCase();
    const task = rows.find((item) => item.identifier.toUpperCase() === key);
    if (!task) return;
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-task-id="${task.id}"]:not([inert] *)`);
    if (el) {
      revealRow(el);
      scrolledOpenTaskRef.current = openTaskKey;
      return;
    }
    for (const group of groups) {
      const index = (builtRows.get(group.key) ?? []).findIndex((row) => row.task.id === task.id);
      if (index >= 0) {
        scrollers.current.get(group.key)?.(index);
        scrolledOpenTaskRef.current = openTaskKey;
      }
    }
  }, [openTaskKey, rows, groups, builtRows]);

  const onRowClick = (event: MouseEvent, task: Task) => {
    if (event.shiftKey) {
      event.preventDefault();
      selectRange(task.id);
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      toggleSelected(task.id);
      return;
    }
    anchorRef.current = task.id;
    setFocusedId(task.id);
    onOpenTask(task.identifier);
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, task: Task) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onOpenTask(task.identifier);
    } else if (event.key === "ArrowRight" && !event.shiftKey) {
      const node = nodeById.get(task.id);
      if (!node?.hasChildren || openIdsRef.current.has(task.id)) return;
      event.preventDefault();
      toggleOpen(task);
    } else if (event.key === "ArrowLeft" && !event.shiftKey) {
      const node = nodeById.get(task.id);
      if (!node?.hasChildren || !openIdsRef.current.has(task.id)) return;
      event.preventDefault();
      toggleOpen(task);
    } else if (event.key === " ") {
      event.preventDefault();
      toggleSelected(task.id);
    }
  };

  const setGroupCollapsed = useCallback((key: string, isCollapsed: boolean) => {
    setCollapsed((prev) => {
      if (prev.has(key) === isCollapsed) return prev;
      const next = new Set(prev);
      if (isCollapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const selectGroup = useCallback((groupRows: ListRowNode[], checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const row of groupRows) {
        if (checked) next.add(row.task.id);
        else next.delete(row.task.id);
      }
      return next;
    });
  }, []);

  const total = groups.reduce((sum, g) => sum + g.tasks.length, 0);
  const tabStopId = focusedId ?? rows[0]?.id ?? null;

  const rowHandlersRef = useRef({ onRowClick, onRowKeyDown });
  rowHandlersRef.current = { onRowClick, onRowKeyDown };
  const handleRowClick = useCallback(
    (event: MouseEvent, task: Task) => rowHandlersRef.current.onRowClick(event, task),
    [],
  );
  const handleRowKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, task: Task) => rowHandlersRef.current.onRowKeyDown(event, task),
    [],
  );

  const onToggleDone = useStableTaskCompletion();
  const anySelected = selected.size > 0;
  // One stable object, so opening a task leaves every group and row it does not touch alone.
  const rowProps = useMemo<RowSharedProps>(
    () => ({
      dueOpts,
      anySelected,
      labelsWidth,
      dueWidth,
      listProps,
      reducedMotion,
      onRowClick: handleRowClick,
      onRowKeyDown: handleRowKeyDown,
      onToggleDone,
      onToggleSelected: toggleSelected,
      onToggleOpen: toggleOpen,
      onPreloadSubtasks: preloadSubtasks,
      onFocusRow: setFocusedId,
      onCellEditingChange,
      onOpenMenu: openCellMenu,
      multiUser,
      stacked: layout.stacked,
    }),
    [
      dueOpts,
      anySelected,
      labelsWidth,
      dueWidth,
      listProps,
      reducedMotion,
      multiUser,
      layout.stacked,
      handleRowClick,
      handleRowKeyDown,
      onToggleDone,
      toggleSelected,
      toggleOpen,
      preloadSubtasks,
      onCellEditingChange,
      openCellMenu,
    ],
  );

  return (
    <div
      ref={containerRef}
      data-list-root
      className={cn("@container/list flex flex-col pb-20", hasProps ? "-mr-5 pr-5" : "max-sm:-mx-2")}
      // Wider than the page scrolls the page itself sideways, which is what lets the header stick.
      style={
        {
          "--id-column": idColumn,
          // Phone rows fit the screen; wider layouts keep titles readable and scroll for custom columns.
          width:
            layout.minWidth === null
              ? undefined
              : hasProps
                ? `max(calc(100% + 20px), ${layout.minWidth}px)`
                : `max(100%, ${layout.minWidth}px)`,
          ...(anySelected && bulkHeight !== null
            ? {
                paddingBottom: `max(80px, calc(${bulkHeight}px + max(16px, env(safe-area-inset-bottom)) + 12px))`,
              }
            : {}),
        } as CSSProperties
      }
    >
      {total === 0 && filtered && !searching ? (
        <PageState title="No matching tasks" description="Try a different search or clear the filters." />
      ) : (
        <>
          {!layout.stacked && (
            <ListHeader
              boardId={boardId}
              properties={properties}
              listProps={listProps}
              labelsWidth={labelsWidth}
              dueWidth={dueWidth}
              showAssignee={multiUser}
              sort={sort}
              onSortChange={onSortChange}
              onManageProperties={onManageProperties}
              onHideProperty={hideProperty}
            />
          )}
          <div className="mt-1 flex flex-col gap-3">
            {groups.map((group) => (
              <GroupSection
                key={group.key}
                boardId={boardId}
                group={group}
                rows={builtRows.get(group.key) ?? NO_ROWS}
                collapsed={collapsed.has(group.key)}
                selected={selected}
                tabStopId={tabStopId}
                filtered={filtered}
                scrollers={scrollers}
                rowProps={rowProps}
                onCollapse={setGroupCollapsed}
                onSelectGroup={selectGroup}
              />
            ))}
          </div>
        </>
      )}

      <BulkBar
        boardId={boardId}
        cards={cards}
        selected={visibleSelection}
        dueOpts={dueOpts}
        onClear={clearSelection}
        onHeightChange={onBulkHeight}
      />
      <TaskMenu
        menu={cellMenu}
        actions={taskActions}
        onClose={() => setCellMenu(null)}
        onClosed={() => {
          if (document.activeElement === document.body || document.activeElement === null) restoreRowFocus();
        }}
      />
    </div>
  );
});

/** A row as it looks right now: `state` and `tinted` come from `useSettling`. */
type ListRowView = ListRowNode & { state?: Entry<Task>["state"]; tinted: boolean };

const NO_ROWS: ListRowView[] = [];
const subtasksKey = (parentId: string) => `subtasks:${parentId}`;
const isGone = ({ state }: ListRowView) => state === "held" || state === "closing";

/** Subtasks leave with their main task, although they are still in its list. */
function withStates(rows: ListRowNode[], groupKey: string, settled: SettledView<Task>): ListRowView[] {
  const states = new Map<string, Map<string, Entry<Task>["state"]>>();
  const stateIn = (key: string, id: string) => {
    let list = states.get(key);
    if (!list) {
      list = new Map(settled.shown[key]?.flatMap((e) => (e.state ? [[e.item.id, e.state] as const] : [])));
      states.set(key, list);
    }
    return list.get(id);
  };
  let above: { depth: number; state: Entry<Task>["state"] } | null = null;
  return rows.map((row) => {
    if (above && row.depth <= above.depth) above = null;
    const key = row.depth === 0 ? groupKey : subtasksKey(row.task.parentTaskId ?? "");
    const state = above?.state ?? stateIn(key, row.task.id);
    if (!above && state) above = { depth: row.depth, state };
    const isLeaving = state === "held" || state === "closing";
    return { ...row, state, tinted: !isLeaving && settled.tinted.has(row.task.id) };
  });
}

/** One stage: its header with select-all, name, count and add button, then its rows. */
const GroupSection = memo(function GroupSection({
  boardId,
  group,
  rows,
  collapsed,
  selected,
  tabStopId,
  filtered,
  scrollers,
  rowProps,
  onCollapse,
  onSelectGroup,
}: {
  boardId: string;
  group: Group;
  rows: ListRowView[];
  collapsed: boolean;
  selected: Set<string>;
  tabStopId: string | null;
  filtered: boolean;
  scrollers: RefObject<Map<string, (index: number) => void>>;
  rowProps: RowSharedProps;
  onCollapse: (key: string, collapsed: boolean) => void;
  onSelectGroup: (rows: ListRowNode[], checked: boolean) => void;
}) {
  const adding = useQuickAddSlot(boardId, group.stageId);
  const startAdding = () => {
    onCollapse(group.key, false);
    adding.start();
  };
  const registerScroller = useCallback(
    (fn: ((index: number) => void) | null) => {
      if (fn) scrollers.current.set(group.key, fn);
      else scrollers.current.delete(group.key);
    },
    [group.key, scrollers],
  );
  const selectable = rows.filter((row) => !row.closing && !isGone(row));
  // While filtering, a stage without matches is its header alone; the 0 says the rest.
  const hasBody = !collapsed && (rows.length > 0 || !filtered || adding.open);
  const groupSelected = selectable.filter((row) => selected.has(row.task.id)).length;
  const allSelected = selectable.length > 0 && groupSelected === selectable.length;

  return (
    <section
      aria-label={`${group.name} stage`}
      className="rounded-[var(--radius-lg)] border border-border bg-surface"
    >
      <header
        className={cn(
          "flex h-8 items-center px-2 pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-1",
          hasBody && "border-b border-border",
        )}
      >
        {/* Stays in view while the columns scroll sideways. Sticky insets start inside the page padding. */}
        <div className="sticky left-[9px] flex max-sm:left-px min-w-0 items-center gap-1.5 sm:gap-2 pointer-coarse:gap-0">
          <span className="inline-flex shrink-0 items-center justify-center pointer-coarse:w-10">
            <Checkbox
              checked={allSelected ? true : groupSelected > 0 ? "indeterminate" : false}
              onCheckedChange={(checked) => onSelectGroup(selectable, checked)}
              disabled={selectable.length === 0}
              aria-label={`Select all tasks in ${group.name}`}
            />
          </span>
          <button
            type="button"
            onClick={() => onCollapse(group.key, !collapsed)}
            aria-expanded={!collapsed}
            className="flex h-6 min-w-0 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] text-left pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:pr-2"
          >
            <span className="flex w-4 shrink-0 justify-center">
              <ChevronRight
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform",
                  !collapsed && "rotate-90",
                )}
                aria-hidden="true"
              />
            </span>
            <span className="flex w-6 shrink-0 justify-center">
              {group.stage ? (
                <StageIcon index={group.stage.index} count={group.stage.count} color={group.color} />
              ) : (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-ink-muted/50"
                  style={group.color ? { backgroundColor: group.color } : undefined}
                />
              )}
            </span>
            <h2 className="truncate text-sm font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-body)]">
              {group.name}
            </h2>
            <span className="text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {group.tasks.length}
            </span>
          </button>
          {group.stageId && <QuickAddButton stageName={group.name} onClick={startAdding} />}
        </div>
      </header>
      {hasBody && (
        <>
          {group.stageId && adding.open && (
            <div className={cn("p-1", rows.length > 0 && "border-b border-border")}>
              <div className="sticky left-[5px] max-w-xl">
                <QuickAdd
                  boardId={boardId}
                  stageId={group.stageId}
                  stageName={group.name}
                  position={group.topPosition}
                  inputRef={adding.inputRef}
                  onCancel={adding.cancel}
                  onLeaveEmpty={adding.leaveEmpty}
                />
              </div>
            </div>
          )}
          {rows.length > VIRTUALIZE_AFTER ? (
            <VirtualRows
              rows={rows}
              stage={group.stage}
              selected={selected}
              tabStopId={tabStopId}
              registerScroller={registerScroller}
              rowProps={rowProps}
            />
          ) : (
            rows.length > 0 && (
              // biome-ignore lint/a11y/useSemanticElements: rows are focusable divs, which a <ul> can't hold
              <div role="list" data-task-list aria-label={`${group.name} tasks`}>
                {rows.map((row) => (
                  <ListRow
                    key={row.task.id}
                    {...rowNodeProps(row, group.stage)}
                    isSelected={selected.has(row.task.id)}
                    isTabStop={tabStopId === row.task.id}
                    {...rowProps}
                  />
                ))}
              </div>
            )
          )}
          {rows.length === 0 &&
            !filtered &&
            (group.stageId ? (
              // The plus and the words line up with the stage circles and ids of the rows above.
              !adding.open && <QuickAddLine onClick={startAdding} className="pl-9.5 sm:gap-3! sm:pl-[61px]" />
            ) : (
              <p className="px-3 py-2 text-xs text-ink-muted">No tasks</p>
            ))}
        </>
      )}
    </section>
  );
});

/** A row node as plain props, so memoized rows compare values instead of new objects. */
function rowNodeProps(row: ListRowView, stage: TaskStage | null) {
  return {
    task: row.task,
    depth: row.depth,
    guideKey: row.above.map((line) => (line ? "1" : "0")).join(""),
    isLast: row.isLast,
    hasChildren: row.hasChildren,
    expanded: row.expanded,
    closing: row.closing,
    animateIn: row.animateIn,
    state: row.state,
    tinted: row.tinted,
    stage: row.depth === 0 ? stage : null,
  };
}

/** Column names in one line that stays at the top of the page while the groups scroll under it. */
function ListHeader({
  boardId,
  properties,
  listProps,
  labelsWidth,
  dueWidth,
  showAssignee,
  sort,
  onSortChange,
  onManageProperties,
  onHideProperty,
}: {
  boardId: string;
  properties: BoardProperty[];
  listProps: BoardProperty[];
  labelsWidth: number;
  dueWidth: number;
  showAssignee: boolean;
  sort: BoardSort | null;
  onSortChange: (sort: BoardSort | null) => void;
  onManageProperties: () => void;
  onHideProperty: (property: BoardProperty) => void;
}) {
  const reorder = useReorderProperties(boardId);
  const { toast } = useToast();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const visibleIds = listProps.map((property) => property.id);
    const from = visibleIds.indexOf(String(active.id));
    const to = visibleIds.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const nextVisible = arrayMove(visibleIds, from, to);
    const visible = new Set(visibleIds);
    let index = 0;
    const allIds = properties.map((property) =>
      visible.has(property.id) ? (nextVisible[index++] ?? property.id) : property.id,
    );
    reorder.mutate(allIds, {
      onError: (error) =>
        toast({
          title: "Could not reorder properties",
          description: errorMessage(error, "Failed to save the order."),
          variant: "danger",
          group: {
            key: "failed:property",
            title: (count) => `Could not update ${count} properties`,
          },
        }),
    });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext
        items={listProps.map((property) => property.id)}
        strategy={horizontalListSortingStrategy}
      >
        <div
          className={cn(
            "sticky -top-5 z-20 bg-bg",
            // Reaches the page edges, so rows never show beside it while they scroll under it.
            listProps.length > 0 ? "-mx-5 px-5" : "-mx-3 px-3 sm:-mx-5 sm:px-5",
          )}
        >
          <div
            className={cn(
              ROW_LINE,
              "mx-px h-7 select-none text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]",
            )}
          >
            <span className={COLUMN.select} aria-hidden="true" />
            <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 pointer-coarse:gap-0">
              <span className={COLUMN.chevron} aria-hidden="true" />
              <span className={COLUMN.stage} aria-hidden="true" />
              <span className={COLUMN.id} aria-hidden="true" />
              <span className={cn(COLUMN.title, "pointer-coarse:pl-1")}>Title</span>
            </div>
            <span className={COLUMN.marks} aria-hidden="true" />
            {showAssignee && <span className={COLUMN.assignee} aria-hidden="true" />}
            <span className={COLUMN.due} style={{ width: dueWidth }}>
              Due
            </span>
            {listProps.map((property) => (
              <ListHeaderCell
                key={property.id}
                property={property}
                sort={sort}
                onSortChange={onSortChange}
                onManageProperties={onManageProperties}
                onHideProperty={onHideProperty}
              />
            ))}
            {labelsWidth > 0 && (
              <span className={COLUMN.labels} style={{ width: labelsWidth }}>
                Labels
              </span>
            )}
          </div>
        </div>
      </SortableContext>
    </DndContext>
  );
}

function ListHeaderCell({
  property,
  sort,
  onSortChange,
  onManageProperties,
  onHideProperty,
}: {
  property: BoardProperty;
  sort: BoardSort | null;
  onSortChange: (sort: BoardSort | null) => void;
  onManageProperties: () => void;
  onHideProperty: (property: BoardProperty) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: property.id,
  });
  const active = sort?.prop === property.id;
  const align = propertyColumnAlign(property.type);

  const cycleSort = () => {
    if (!active) onSortChange({ prop: property.id, dir: "asc" });
    else if (sort?.dir === "asc") onSortChange({ prop: property.id, dir: "desc" });
    else onSortChange(null);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: sortable header cell; dnd adds button semantics
    <div
      ref={setNodeRef}
      style={{
        width: propertyColumnPixels(property.type),
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      {...attributes}
      {...listeners}
      data-property-header={property.id}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={cn(
        "group/hcell relative flex h-7 shrink-0 cursor-grab touch-none items-center",
        isDragging && "opacity-40",
      )}
    >
      <button
        type="button"
        onClick={cycleSort}
        aria-label={`Sort by ${property.name}`}
        className={cn(
          "flex h-7 w-full min-w-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] outline-none focus-visible:ring-2 focus-visible:ring-accent/30",
          align,
          active && "text-ink",
        )}
      >
        <span className="truncate">{property.name}</span>
        {active &&
          (sort?.dir === "asc" ? (
            <ArrowUp className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <ArrowDown className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          ))}
      </button>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Options for ${property.name}`}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute right-0 top-1/2 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] bg-bg text-ink-muted opacity-0 transition-opacity duration-100 hover:bg-surface-hover hover:text-ink focus-visible:opacity-100 group-hover/hcell:opacity-100"
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuItem onSelect={() => onSortChange({ prop: property.id, dir: "asc" })}>
            Sort ascending
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onSortChange({ prop: property.id, dir: "desc" })}>
            Sort descending
          </DropdownMenuItem>
          {active && <DropdownMenuItem onSelect={() => onSortChange(null)}>Clear sort</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onHideProperty(property)}>Hide from list</DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setMenuOpen(false);
              onManageProperties();
            }}
          >
            Manage properties…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The label column is as wide as its fullest cell, between room for its name and this. */
const LABELS_MAX_WIDTH = 160;
const LABELS_MIN_WIDTH = 48;
const LIST_LABEL_GAP = 6;

let labelMeasureCanvas: HTMLCanvasElement | null = null;
const labelTextWidths = new Map<string, number>();

function measureLabelText(text: string): number {
  const cached = labelTextWidths.get(text);
  if (cached !== undefined) return cached;
  if (typeof document === "undefined") return text.length * 6;
  labelMeasureCanvas ??= document.createElement("canvas");
  const ctx = labelMeasureCanvas.getContext("2d");
  if (!ctx) return text.length * 6;
  ctx.font = '400 11px "Inter Variable", Inter, system-ui, sans-serif';
  const width = ctx.measureText(text).width;
  labelTextWidths.set(text, width);
  return width;
}

/** How many of the labels fit in `max` pixels beside a "+N" for the rest, and the width that takes. */
function fitLabels(labels: Task["labels"], max: number): { shown: number; width: number } {
  const widths = labels.map((label) => 24 + measureLabelText(label.name));
  for (let shown = labels.length; shown > 0; shown -= 1) {
    const pills = widths.slice(0, shown).reduce((sum, width) => sum + width + LIST_LABEL_GAP, 0);
    const rest = labels.length - shown;
    // Measured with zeros, as the count is drawn in digits of equal width.
    const count = `+${"0".repeat(String(rest).length)}`;
    const width = Math.ceil(rest > 0 ? pills + 14 + measureLabelText(count) : pills - LIST_LABEL_GAP);
    if (width <= max) return { shown, width };
    // Always one name, shortened if it has to be.
    if (shown === 1) return { shown, width: max };
  }
  return { shown: 0, width: 0 };
}

function labelColumnWidth(tasks: readonly Task[]): number {
  let width = 0;
  for (const task of tasks) {
    if (task.labels.length > 0) width = Math.max(width, fitLabels(task.labels, LABELS_MAX_WIDTH).width);
  }
  return width && Math.min(LABELS_MAX_WIDTH, Math.max(LABELS_MIN_WIDTH, width));
}

/** As wide as the longest due date shown, so what it does not need goes to the titles. */
function dueColumnWidth(tasks: readonly Task[], dueOpts: DueOptions): number {
  let width = 56;
  for (const task of tasks) {
    const label = formatDue(task.dueAt, dueOpts);
    // Icon, gap, padding and border take 30px; overdue and today are a little wider in medium weight.
    if (label) width = Math.max(width, 30 + Math.ceil(measureLabelText(label) * 1.04));
  }
  return width;
}

function ListLabels({ labels, width }: { labels: Task["labels"]; width: number }) {
  if (!labels.length) return null;
  const { shown } = fitLabels(labels, width);
  const hidden = labels.length - shown;
  return (
    <>
      {labels.slice(0, shown).map((label) => (
        <span
          key={label.id}
          title={shown === 1 ? label.name : undefined}
          className={cn(
            PILL_CLASS,
            "border-border bg-surface-subtle text-ink-secondary",
            shown === 1 ? "min-w-0" : "shrink-0",
          )}
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted"
            style={label.color ? { backgroundColor: label.color } : undefined}
          />
          <span className="truncate">{label.name}</span>
        </span>
      ))}
      {hidden > 0 && (
        <span
          title={labels
            .slice(shown)
            .map((label) => label.name)
            .join(", ")}
          className={cn(PILL_CLASS, "shrink-0 border-border bg-surface-subtle tabular-nums text-ink-muted")}
        >
          +{hidden}
        </span>
      )}
    </>
  );
}

const LIST_CELL_TRIGGER =
  "flex h-8 min-w-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-body)]";

function ListCellEmpty() {
  return (
    <span
      aria-hidden="true"
      className="text-ink-muted opacity-0 group-hover/cell:opacity-100 group-focus/cell:opacity-100"
    >
      –
    </span>
  );
}

type RowSharedProps = {
  dueOpts: DueOptions;
  anySelected: boolean;
  /** Width of the label column; 0 when no shown task has a label. */
  labelsWidth: number;
  dueWidth: number;
  listProps: BoardProperty[];
  reducedMotion: boolean;
  multiUser: boolean;
  stacked: boolean;
  onRowClick: (event: MouseEvent, task: Task) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, task: Task) => void;
  onToggleDone: (task: Task, nextDone: boolean) => void;
  onToggleSelected: (taskId: string) => void;
  onToggleOpen: (task: Task) => void;
  onPreloadSubtasks: (task: Task) => void;
  onFocusRow: (taskId: string) => void;
  onCellEditingChange: (task: Task, key: string, open: boolean) => void;
  onOpenMenu: (kind: TaskMenuKind, task: Task, el: HTMLElement) => void;
};

function VirtualRows({
  rows,
  stage,
  selected,
  tabStopId,
  registerScroller,
  rowProps,
}: {
  rowProps: RowSharedProps;
  rows: ListRowView[];
  stage: TaskStage | null;
  selected: Set<string>;
  tabStopId: string | null;
  registerScroller: (fn: ((index: number) => void) | null) => void;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const getScrollElement = useCallback(() => anchorRef.current?.closest("main") ?? null, []);
  const rowHeight =
    typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches ? 44 : ROW_HEIGHT;
  const stacked = rowProps.stacked;
  const stackedMeta = new Map(rows.map((row) => [row.task.id, stackedRowHasMeta(row.task)]));
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    // Rows that leave give up their height while they fade.
    estimateSize: (index) => {
      const row = rows[index];
      if (!row) return rowHeight;
      if (row.state === "closing") return 0;
      if (stacked) return stackedRowEstimate(stackedMeta.get(row.task.id) ?? false, rowHeight > ROW_HEIGHT);
      return rowHeight;
    },
    overscan: 12,
    scrollMargin,
    scrollPaddingStart: rowHeight,
  });

  const moving = rows.some((row) => row.state === "closing" || row.state === "opening");
  const closingKey = rows.flatMap((row) => (row.state === "closing" ? [row.task.id] : [])).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the rows whose size changed
  useLayoutEffect(() => virtualizer.measure(), [closingKey, stacked, virtualizer]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const scroller = anchor.closest("main");
    if (!scroller) return;
    const measure = () => {
      const next =
        anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setScrollMargin((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    const listRoot = anchor.closest("[data-list-root]");
    if (listRoot) observer.observe(listRoot);
    observer.observe(scroller);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    registerScroller((index) => virtualizer.scrollToIndex(index, { align: "auto" }));
    return () => registerScroller(null);
  }, [registerScroller, virtualizer]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: rows are focusable divs, which a <ul> can't hold
    <div ref={anchorRef} role="list" data-task-list>
      <div
        className={cn("relative w-full", moving && "transition-[height] duration-[180ms] ease-out")}
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <div
              key={row.task.id}
              data-index={item.index}
              ref={stacked ? virtualizer.measureElement : undefined}
              className={cn(
                "absolute left-0 top-0 w-full",
                moving && "transition-transform duration-[180ms] ease-out",
              )}
              style={{
                ...(stacked ? {} : { height: item.size }),
                transform: `translateY(${item.start - scrollMargin}px)`,
              }}
            >
              <ListRow
                {...rowNodeProps(row, stage)}
                isSelected={selected.has(row.task.id)}
                isTabStop={tabStopId === row.task.id}
                virtualized
                {...rowProps}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

const ListRow = memo(function ListRow({
  task,
  depth,
  guideKey,
  isLast,
  hasChildren,
  expanded,
  closing,
  animateIn,
  state,
  tinted,
  stage,
  dueOpts,
  isSelected,
  anySelected,
  isTabStop,
  labelsWidth,
  dueWidth,
  listProps,
  reducedMotion,
  multiUser,
  stacked,
  virtualized,
  onRowClick,
  onRowKeyDown,
  onToggleDone,
  onToggleSelected,
  onToggleOpen,
  onPreloadSubtasks,
  onFocusRow,
  onCellEditingChange,
  onOpenMenu,
}: RowSharedProps & {
  task: Task;
  depth: number;
  guideKey: string;
  isLast: boolean;
  hasChildren: boolean;
  expanded: boolean;
  closing: boolean;
  animateIn: boolean;
  state?: Entry<Task>["state"];
  tinted: boolean;
  stage: TaskStage | null;
  isSelected: boolean;
  isTabStop: boolean;
  virtualized?: boolean;
}) {
  const done = task.status === "done";
  const keys = ariaKeysFor("list", multiUser);
  const assigneeText = multiUser
    ? task.assignee
      ? `, assigned to ${task.assignee.username}${offSuffix(task.assignee)}`
      : ", unassigned"
    : "";
  const animation = reducedMotion
    ? undefined
    : closing
      ? virtualized
        ? "tb-row-fade-out pointer-events-none"
        : stacked
          ? "tb-row-close-narrow pointer-events-none"
          : "tb-row-close pointer-events-none"
      : animateIn
        ? virtualized
          ? "tb-row-fade-in"
          : stacked
            ? "tb-row-open-narrow"
            : "tb-row-open"
        : undefined;
  const guideLines: Array<{ id: string; left: number }> = [];
  for (let level = 0; level < guideKey.length; level += 1) {
    if (guideKey[level] === "1") {
      guideLines.push({ id: `guide-${level}`, left: level * NEST_INDENT + 7 });
    }
  }

  const fold = foldMarks(task);
  return (
    <div
      inert={state === "held" || state === "closing"}
      className={cn(
        "tb-row overflow-hidden",
        stacked ? "" : "h-8 pointer-coarse:h-[var(--tb-row-h)]",
        state === "closing" && (virtualized ? "opacity-0" : "tb-row-leaving"),
        state === "opening" && (virtualized ? "starting:opacity-0" : "tb-row-arriving"),
        animation,
      )}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a row holds buttons, so it can't be a <button> itself */}
      <div
        role="listitem"
        tabIndex={isTabStop ? 0 : -1}
        data-task-id={task.id}
        aria-keyshortcuts={keys}
        aria-label={`${task.identifier} ${task.title ?? "Untitled task"}${assigneeText}`}
        onMouseEnter={hasChildren ? () => onPreloadSubtasks(task) : undefined}
        onMouseDown={(event) => {
          // Shift-click selects a range of rows, not the text between them.
          if (event.shiftKey) event.preventDefault();
        }}
        onClick={(event) => !closing && onRowClick(event, task)}
        onKeyDown={(event) => !closing && onRowKeyDown(event, task)}
        onFocus={(event) => event.target === event.currentTarget && onFocusRow(task.id)}
        className={cn(
          stacked
            ? "flex cursor-pointer items-start gap-1.5 px-2 py-1 text-sm outline-none pointer-coarse:gap-0 pointer-coarse:px-1 pointer-coarse:py-2.5 pointer-coarse:text-[length:var(--tb-text-body)]"
            : cn(
                ROW_LINE,
                "group h-8 cursor-pointer text-sm outline-none pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-body)]",
              ),
          "group",
          "hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:shadow-[inset_2px_0_0_var(--tb-accent)]",
          isSelected && "bg-accent-soft hover:bg-accent-soft",
          closing && "pointer-events-none",
          tinted && "tb-row-settled",
        )}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: stops row clicks from reaching the row */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the checkbox inside handles its own keys */}
        <span
          className={cn(
            "flex w-4 shrink-0 transition-opacity pointer-coarse:w-10 pointer-coarse:justify-center",
            stacked && "h-6 items-center",
            isSelected || anySelected ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100",
            "sm:group-focus-visible:opacity-100",
          )}
          onClick={(event) => event.stopPropagation()}
        >
          <Checkbox
            checked={isSelected}
            onCheckedChange={() => onToggleSelected(task.id)}
            aria-label={`Select ${task.identifier}`}
          />
        </span>
        {stacked ? (
          <div
            className="relative flex min-w-0 flex-1 items-start"
            style={{ paddingLeft: depth * NEST_INDENT }}
          >
            {depth > 0 && (
              <>
                {guideLines.map((line) => (
                  <span
                    key={line.id}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 w-px bg-border"
                    style={{ left: line.left }}
                  />
                ))}
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute w-px bg-border",
                    isLast ? "top-0 h-1/2" : "inset-y-0",
                  )}
                  style={{ left: (depth - 1) * NEST_INDENT + 7 }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute h-px bg-border"
                  style={{
                    left: (depth - 1) * NEST_INDENT + 7,
                    top: "50%",
                    width: NEST_INDENT - 7,
                  }}
                />
              </>
            )}
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center pointer-coarse:w-10">
              <StageCompleteButton task={task} stage={stage} onToggle={() => onToggleDone(task, !done)} />
            </span>
            <div className="ml-1.5 flex min-w-0 flex-1 flex-col pointer-coarse:ml-1">
              <div className="flex h-6 min-w-0 items-center gap-1.5 sm:gap-2 pointer-coarse:gap-1">
                <span
                  title={task.title ?? undefined}
                  className={cn(
                    "min-w-0 flex-1 truncate text-ink transition-colors duration-[140ms]",
                    done && "text-ink-muted line-through decoration-ink-muted/60",
                    !task.title && "italic text-ink-muted",
                  )}
                >
                  {task.title ?? "Untitled task"}
                </span>
                {multiUser && task.assignee && (
                  <button
                    type="button"
                    aria-label={`Assignee: ${task.assignee.username}${offSuffix(task.assignee)}`}
                    title={`Assigned to ${task.assignee.username}${offSuffix(task.assignee)}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenMenu("assignee", task, event.currentTarget);
                    }}
                    className="tb-hit-40 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
                  >
                    <Avatar
                      user={task.assignee}
                      size="md"
                      label={`Assigned to ${task.assignee.username}${offSuffix(task.assignee)}`}
                    />
                  </button>
                )}
              </div>
              {(task.priority !== "none" ||
                Boolean(task.dueAt) ||
                task.progress.total > 0 ||
                Boolean(task.needsYou) ||
                Boolean(task.agentChanged)) && (
                <div className="@container/title mt-0.5 flex min-h-5 min-w-0 items-center gap-2 text-xs text-ink-muted pointer-coarse:gap-2.5 pointer-coarse:text-[length:var(--tb-text-secondary)]">
                  {task.agentChanged && <AgentChangedMark changed />}
                  {task.priority !== "none" && (
                    <button
                      type="button"
                      aria-label={`Priority: ${task.priority}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenMenu("priority", task, event.currentTarget);
                      }}
                      className="tb-hit-40 inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
                    >
                      <PriorityIcon priority={task.priority} />
                    </button>
                  )}
                  {task.dueAt && (
                    <button
                      type="button"
                      aria-label={`Due date: ${formatDue(task.dueAt, dueOpts) ?? "empty"}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenMenu("date", task, event.currentTarget);
                      }}
                      className="tb-hit-40 inline-flex min-h-4 min-w-0 cursor-pointer items-center rounded-[var(--radius-sm)] outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
                    >
                      <DueChip
                        task={task}
                        dueOpts={dueOpts}
                        className="h-4 border-0 bg-transparent px-0 text-xs pointer-coarse:text-[length:var(--tb-text-secondary)]"
                      />
                    </button>
                  )}
                  <SubtaskProgressButton
                    progress={task.progress}
                    expanded={expanded}
                    identifier={task.identifier}
                    onToggle={() => onToggleOpen(task)}
                  />
                  <NeedsYouPill
                    needsYou={task.needsYou}
                    // Beside a date the line has no room for its words.
                    labelClassName={task.dueAt ? "@max-[320px]/title:sr-only" : undefined}
                  />
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            <div
              className="relative flex h-full min-w-0 flex-1 items-center gap-1.5 sm:gap-2 pointer-coarse:gap-0"
              style={{ paddingLeft: depth * NEST_INDENT }}
            >
              {depth > 0 && (
                <>
                  {guideLines.map((line) => (
                    <span
                      key={line.id}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 w-px bg-border"
                      style={{ left: line.left }}
                    />
                  ))}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute w-px bg-border",
                      isLast ? "top-0 h-1/2" : "inset-y-0",
                    )}
                    style={{ left: (depth - 1) * NEST_INDENT + 7 }}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute h-px bg-border"
                    style={{
                      left: (depth - 1) * NEST_INDENT + 7,
                      top: "50%",
                      width: NEST_INDENT - 7,
                    }}
                  />
                </>
              )}
              <span className={cn(COLUMN.chevron, "items-center justify-center")}>
                {hasChildren && (
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "Hide" : "Show"} subtasks of ${task.identifier}`}
                    title={expanded ? "Hide subtasks" : "Show subtasks"}
                    onMouseEnter={() => onPreloadSubtasks(task)}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleOpen(task);
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                    className="relative z-10 -mx-1 inline-flex h-6 w-6 max-w-none shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted outline-none transition-colors duration-100 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:mx-0 pointer-coarse:h-10 pointer-coarse:w-10"
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 transition-transform duration-150 ease-out",
                        expanded && "rotate-90",
                      )}
                    />
                  </button>
                )}
              </span>
              <span className="inline-flex shrink-0 items-center justify-center pointer-coarse:w-10">
                <StageCompleteButton task={task} stage={stage} onToggle={() => onToggleDone(task, !done)} />
              </span>
              <span
                className={cn(
                  COLUMN.id,
                  "text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]",
                )}
              >
                {task.identifier}
              </span>
              <div className={cn(COLUMN.title, "pointer-coarse:pl-1")}>
                <span
                  title={task.title ?? undefined}
                  className={cn(
                    "shrink-[9999] truncate text-ink transition-colors duration-[140ms]",
                    // A short title takes no more than its own width.
                    (task.title?.length ?? 0) > SHORT_TITLE ? "min-w-24" : "min-w-0",
                    done && "text-ink-muted line-through decoration-ink-muted/60",
                    !task.title && "italic text-ink-muted",
                  )}
                >
                  {task.title ?? "Untitled task"}
                </span>
                <SubtaskProgressButton
                  progress={task.progress}
                  expanded={expanded}
                  identifier={task.identifier}
                  onToggle={() => onToggleOpen(task)}
                />
                <span className="ml-auto flex min-w-0 items-center gap-1.5">
                  <NeedsYouPill needsYou={task.needsYou} labelClassName={fold.needsYou} />
                  <DependencyPill
                    task={task}
                    className={fold.dependency}
                    labelClassName={fold.dependencyName}
                  />
                </span>
              </div>
            </div>
            <span className={COLUMN.marks}>
              <AgentChangedMark changed={task.agentChanged} />
              <button
                type="button"
                aria-label={`Priority: ${task.priority === "none" ? "none" : task.priority}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenMenu("priority", task, event.currentTarget);
                }}
                className={cn(
                  LIST_CELL_TRIGGER,
                  "group/cell relative w-3.5 shrink-0 justify-center before:absolute before:inset-y-0 before:-inset-x-1.5 pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:w-[var(--tb-hit-sm)] pointer-coarse:before:hidden",
                )}
              >
                {task.priority === "none" ? <ListCellEmpty /> : <PriorityIcon priority={task.priority} />}
              </button>
            </span>
            {multiUser && (
              <span className={COLUMN.assignee}>
                <button
                  type="button"
                  aria-label={`Assignee: ${
                    task.assignee ? `${task.assignee.username}${offSuffix(task.assignee)}` : "empty"
                  }`}
                  title={
                    task.assignee
                      ? `Assigned to ${task.assignee.username}${offSuffix(task.assignee)}`
                      : "Unassigned"
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenMenu("assignee", task, event.currentTarget);
                  }}
                  className={cn(
                    LIST_CELL_TRIGGER,
                    "group/cell relative w-6 shrink-0 justify-center pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:w-[var(--tb-hit-sm)]",
                  )}
                >
                  {task.assignee ? (
                    <Avatar
                      user={task.assignee}
                      size="md"
                      label={`Assigned to ${task.assignee.username}${offSuffix(task.assignee)}`}
                    />
                  ) : (
                    <ListCellEmpty />
                  )}
                </button>
              </span>
            )}
            <span className={COLUMN.due} style={{ width: dueWidth }}>
              <button
                type="button"
                aria-label={`Due date: ${formatDue(task.dueAt, dueOpts) ?? "empty"}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenMenu("date", task, event.currentTarget);
                }}
                className={cn(LIST_CELL_TRIGGER, "group/cell w-full")}
              >
                {task.dueAt ? <DueChip task={task} dueOpts={dueOpts} /> : <ListCellEmpty />}
              </button>
            </span>
            {listProps.map((property) => (
              <ListPropertyCell
                key={property.id}
                task={task}
                property={property}
                tz={dueOpts.tz}
                timeFormat={dueOpts.timeFormat}
                onEditingChange={(open) => onCellEditingChange(task, `${task.id}:${property.id}`, open)}
              />
            ))}
            {labelsWidth > 0 && (
              <span className={COLUMN.labels} style={{ width: labelsWidth }}>
                <button
                  type="button"
                  aria-label={`Labels: ${
                    task.labels.length ? task.labels.map((label) => label.name).join(", ") : "empty"
                  }`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenMenu("labels", task, event.currentTarget);
                  }}
                  className={cn(LIST_CELL_TRIGGER, "group/cell w-full gap-1.5 overflow-hidden")}
                >
                  {task.labels.length ? (
                    <ListLabels labels={task.labels} width={labelsWidth} />
                  ) : (
                    <ListCellEmpty />
                  )}
                </button>
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
});
