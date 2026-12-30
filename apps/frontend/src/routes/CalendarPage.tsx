import { useQueryClient } from "@tanstack/react-query";
import { useRouterState, useSearch } from "@tanstack/react-router";
import type { CalendarTask, Task } from "@taskboard/client";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import {
  useCalendar,
  useMoveTaskToDay,
  useMultiUser,
  useSettings,
  useTaskStages,
  useTasks,
  useUpdateTask,
} from "../api/hooks";
import { calendarQuery } from "../api/queries";
import { CalendarAssigneeFilter } from "../components/calendar/CalendarAssigneeFilter";
import { CalendarQuickAdd } from "../components/calendar/CalendarQuickAdd";
import { CalendarTaskLine } from "../components/calendar/CalendarTaskLine";
import {
  addMonthsToDay,
  buildFiveWeekGrid,
  calendarRangeLabel,
  startOfWeek,
  stepMonthStart,
  stepWeekStart,
} from "../components/calendar/calendarWeeks";
import { usePlacesWithText } from "../components/quick-add/quickAddField";
import { PageState } from "../components/states/PageState";
import { TopBarRow, useTopBar } from "../components/TopBar";
import { calendarAssigneeQuery } from "../lib/calendarFilter";
import { cn } from "../lib/cn";
import { addDays, dayKey, formatCalendarDay, formatMonthDay, safeTimezone, timeFormatOf } from "../lib/date";
import { useHotkey } from "../lib/hotkeys";
import { type Entry, isGone } from "../lib/settling";
import { type Direction, focusRowElement, rowsIn, useKeptFocus, useTaskSurface } from "../lib/taskFocus";
import { useIsMobile } from "../lib/useMediaQuery";
import { useOpenTask } from "../lib/useOpenTask";
import { useSettling } from "../lib/useSettling";
import { Button, Kbd, Popover, PopoverContent, PopoverList, PopoverTrigger, Spinner, useToast } from "../ui";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const NO_DATE = "no-date";
const NO_TASKS: CalendarTask[] = [];
const NO_ENTRIES: Array<Entry<CalendarTask>> = [];
const GRID_COLUMNS = "repeat(5, minmax(0, 1fr)) 0.7fr 0.7fr";

const targetDay = (days: readonly string[], today: string) =>
  days.includes(today) ? today : (days.find((day) => day > today) ?? null);

type CalendarDrag = {
  id: string;
  identifier: string;
  title: string | null;
  fromDay: string | null;
  dueAt: string | null;
  status: Task["status"];
};

export function CalendarPage() {
  useTopBar("Calendar");
  const search = useSearch({ from: "/$workspaceSlug/calendar" });
  const taskParam = useRouterState({
    select: (state) => (state.location.search as { task?: string }).task,
  });
  const { openTask } = useOpenTask();
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const isNarrow = useIsMobile();
  const multiUser = useMultiUser();
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const { toast } = useToast();
  const qc = useQueryClient();

  const today = dayKey(new Date(), tz);
  const currentWeekStart = startOfWeek(today);

  const initialStart = useMemo(() => {
    if (search.month) return startOfWeek(`${search.month}-01`);
    return currentWeekStart;
  }, [search.month, currentWeekStart]);
  const [viewStart, setViewStart] = useState(initialStart);
  const [focusedDay, setFocusedDay] = useState(today);
  const viewStartRef = useRef(initialStart);
  const focusedDayRef = useRef(today);
  const [keyboardFocus, setKeyboardFocus] = useState(false);

  const targetGrid = useMemo(() => buildFiveWeekGrid(viewStart), [viewStart]);
  const assigneeId = calendarAssigneeQuery(assigneeFilter);
  const { data, isPlaceholderData, error, refetch, isFetching } = useCalendar({
    from: targetGrid.from,
    to: targetGrid.to,
    assigneeId,
  });

  const [loadedStart, setLoadedStart] = useState(viewStart);
  useEffect(() => {
    if (!isPlaceholderData && data) setLoadedStart(viewStart);
  }, [isPlaceholderData, data, viewStart]);

  const displayStart = isPlaceholderData ? loadedStart : viewStart;
  const displayGrid = useMemo(() => buildFiveWeekGrid(displayStart), [displayStart]);
  const tasks = data ?? NO_TASKS;

  const moveTaskToDay = useMoveTaskToDay();
  const updateTask = useUpdateTask();

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [quickAddDay, setQuickAddDay] = useState<string | null>(null);
  const daysWithText = usePlacesWithText("calendar:");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const dragRef = useRef<CalendarDrag | null>(null);
  const cellRefs = useRef(new Map<string, HTMLDivElement>());
  const pageRef = useRef<HTMLDivElement>(null);
  const gridWrapRef = useRef<HTMLDivElement | null>(null);
  const agendaRefs = useRef(new Map<string, HTMLElement>());
  const autoScrollDoneRef = useRef(false);
  const todayScrollRef = useRef(false);
  const [rowHeight, setRowHeight] = useState(140);

  const { stageFor } = useTaskStages();

  const noDateEnabled = drawerOpen && !isNarrow;
  const { data: noDateData, isPending: noDatePending } = useTasks(
    {
      status: "open",
      parentTaskId: null,
      noDate: true,
      limit: 100,
      ...(assigneeId !== undefined ? { assigneeId } : {}),
    },
    { enabled: noDateEnabled },
  );
  const noDateTasks = useMemo(
    () =>
      (noDateData?.tasks ?? []).map((task) => ({ ...task, day: "", at: null }) as unknown as CalendarTask),
    [noDateData],
  );

  // Every day has its list, also an empty one, so its last task can close in it.
  const lists = useMemo(() => {
    const byDay: Record<string, CalendarTask[]> = Object.fromEntries(
      displayGrid.weeks.flat().map((day) => [day, []]),
    );
    for (const task of tasks) {
      byDay[task.day] ??= [];
      byDay[task.day]?.push(task);
    }
    byDay[NO_DATE] = noDateTasks;
    return byDay;
  }, [displayGrid.weeks, tasks, noDateTasks]);
  const { shown, tinted } = useSettling<CalendarTask>(lists, {
    resetKey: `${displayStart} ${assigneeFilter}`,
  });
  const entriesOf = (day: string) => shown[day] ?? NO_ENTRIES;

  const agendaDays = displayGrid.weeks
    .flat()
    .filter(
      (day) => entriesOf(day).length > 0 || day === today || day === quickAddDay || daysWithText.has(day),
    );

  const scrollToDay = useCallback((day: string, smooth: boolean) => {
    const el = agendaRefs.current.get(day);
    if (!el) return false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior = smooth && !reduced ? "smooth" : "auto";
    const main = el.closest("main");
    if (main) {
      const pad = parseFloat(getComputedStyle(main).paddingTop) || 0;
      const top = Math.max(
        0,
        el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - pad,
      );
      main.scrollTo({ top, behavior });
    } else {
      el.scrollIntoView({ block: "start", behavior });
    }
    return true;
  }, []);

  useLayoutEffect(() => {
    if (!isNarrow || autoScrollDoneRef.current) return;
    if (!data || isPlaceholderData) return;
    if (displayStart !== currentWeekStart) {
      autoScrollDoneRef.current = true;
      return;
    }
    const root = pageRef.current;
    const main = root?.closest("main");
    if (!root || !main || main.scrollTop > 0) {
      autoScrollDoneRef.current = true;
      return;
    }
    if (main.scrollHeight <= main.clientHeight) return;
    autoScrollDoneRef.current = true;
    const target = targetDay(agendaDays, today);
    if (target) scrollToDay(target, false);
  }, [isNarrow, data, isPlaceholderData, displayStart, currentWeekStart, agendaDays, today, scrollToDay]);

  useLayoutEffect(() => {
    if (!todayScrollRef.current || !isNarrow) return;
    if (!data || isPlaceholderData) return;
    const target = targetDay(agendaDays, today);
    if (!target) return;
    todayScrollRef.current = false;
    scrollToDay(target, true);
  }, [isNarrow, data, isPlaceholderData, agendaDays, today, scrollToDay]);

  // Prefetch the weeks either side once a range has loaded.
  useEffect(() => {
    if (!data || isPlaceholderData) return;
    for (const delta of [-7, 7]) {
      const start = stepWeekStart(viewStart, delta);
      const grid = buildFiveWeekGrid(start);
      void qc.prefetchQuery(
        calendarQuery({ from: grid.from, to: grid.to, ...(assigneeId !== undefined ? { assigneeId } : {}) }),
      );
    }
  }, [qc, data, isPlaceholderData, viewStart, assigneeId]);

  // Measure the week row height so each day shows as many lines as fit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the grid remounts on a new range
  useEffect(() => {
    const el = gridWrapRef.current;
    if (!el || isNarrow) return;
    const update = () => {
      const height = el.clientHeight;
      const rows = Math.max(104, (height - 32) / 5);
      setRowHeight(rows);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isNarrow, displayStart]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: clear the focus ring when the shown range changes
  useEffect(() => {
    setKeyboardFocus(false);
  }, [displayStart]);

  const showStart = (nextStart: string, nextFocus?: string) => {
    viewStartRef.current = nextStart;
    setViewStart(nextStart);
    const end = addDays(nextStart, 34);
    const current = focusedDayRef.current;
    const nextDay = nextFocus ?? (current >= nextStart && current <= end ? current : nextStart);
    focusedDayRef.current = nextDay;
    setFocusedDay(nextDay);
  };

  const moveView = (unit: "week" | "month", delta: number) => {
    const next =
      unit === "month"
        ? stepMonthStart(viewStartRef.current, delta)
        : stepWeekStart(viewStartRef.current, delta);
    showStart(next);
  };

  const returnToToday = () => {
    showStart(currentWeekStart, today);
    setQuickAddDay(null);
    autoScrollDoneRef.current = true;
    if (!isNarrow) return;
    const target =
      displayStart === currentWeekStart && !isPlaceholderData ? targetDay(agendaDays, today) : null;
    if (target && scrollToDay(target, true)) {
      todayScrollRef.current = false;
    } else {
      todayScrollRef.current = true;
    }
  };

  /** The field goes, so the focus goes back to where it was opened from. */
  const closeQuickAdd = (day: string) => {
    setQuickAddDay(null);
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const opener = isNarrow
        ? agendaRefs.current.get(day)?.querySelector<HTMLElement>("[data-quick-add-open]")
        : cellRefs.current.get(day);
      opener?.focus({ preventScroll: true });
    });
  };

  const openQuickAdd = (day: string) => {
    focusedDayRef.current = day;
    setFocusedDay(day);
    setKeyboardFocus(true);
    setQuickAddDay(day);
    const currentStart = viewStartRef.current;
    const end = addDays(currentStart, 34);
    if (day < currentStart || day > end) showStart(startOfWeek(day), day);
  };

  const beginDrag = (drag: CalendarDrag) => {
    dragRef.current = drag;
    setDraggingId(drag.id);
    setOpenDay(null);
  };

  const endDrag = () => {
    dragRef.current = null;
    setDraggingId(null);
    setDropDay(null);
  };

  const handleMoveToDay = async (drag: CalendarDrag, targetDay: string) => {
    if (drag.status === "done") {
      toast({
        title: "Completed tasks cannot be moved",
        description: "Reopen the task first if you want to reschedule it.",
        variant: "danger",
      });
      return;
    }
    if (drag.fromDay === targetDay) return;
    const fromDay = drag.fromDay;
    try {
      if (fromDay === null) {
        await updateTask.mutateAsync({ idOrKey: drag.id, patch: { dueAt: targetDay }, motion: "drop" });
      } else {
        await moveTaskToDay.mutateAsync({ idOrKey: drag.id, day: targetDay, motion: "drop" });
      }
      toast({
        title: `Moved ${drag.identifier} to ${formatCalendarDay(targetDay, tz)}`,
        description: drag.title ?? undefined,
        undoMessage:
          fromDay === null
            ? `Cleared the date of ${drag.identifier}`
            : `${drag.identifier} moved back to ${formatCalendarDay(fromDay, tz)}`,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              if (fromDay === null) {
                await updateTask.mutateAsync({ idOrKey: drag.id, patch: { dueAt: drag.dueAt } });
              } else {
                await moveTaskToDay.mutateAsync({ idOrKey: drag.id, day: fromDay });
              }
              return true;
            } catch (err) {
              if (isApiError(err) && err.status === 404) return false;
              if (isApiError(err) && (err.status === 0 || err.status >= 500)) return "failed";
              toast({
                title: "Could not move task back",
                description: errorMessage(err, "Failed to move task."),
                variant: "danger",
                group: {
                  key: "failed:move-back",
                  title: (count) => `Could not move ${count} tasks back`,
                },
              });
              return false;
            }
          },
        },
      });
    } catch (err) {
      toast({
        title: "Could not reschedule task",
        description: errorMessage(err, "Failed to move task."),
        variant: "danger",
        group: {
          key: "failed:reschedule",
          title: (count) => `Could not reschedule ${count} tasks`,
        },
      });
    }
  };

  const moveFocusedByDays = (delta: number) => {
    setKeyboardFocus(true);
    const next = addDays(focusedDayRef.current, delta);
    const currentStart = viewStartRef.current;
    const end = addDays(currentStart, 34);
    if (next < currentStart || next > end) {
      showStart(startOfWeek(next), next);
    } else {
      focusedDayRef.current = next;
      setFocusedDay(next);
    }
    requestAnimationFrame(() => cellRefs.current.get(next)?.focus({ preventScroll: true }));
  };

  const moveFocusedByMonths = (delta: number) => {
    setKeyboardFocus(true);
    const nextFocus = addMonthsToDay(focusedDayRef.current, delta);
    const nextStart = stepMonthStart(viewStartRef.current, delta);
    showStart(nextStart, nextFocus);
    requestAnimationFrame(() => cellRefs.current.get(nextFocus)?.focus({ preventScroll: true }));
  };

  // ---- Keys on a task; they are in `TaskKeys` ----
  const kept = useKeptFocus(pageRef);
  const step = (direction: Direction) => {
    const rows = rowsIn(pageRef.current);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const cell = cellRefs.current.get(focusedDayRef.current);
    if (direction === "up" || direction === "down") {
      if (at >= 0) return void focusRowElement(rows[at + (direction === "down" ? 1 : -1)]);
      // From a day: into it, or to the nearest one with a task.
      const isAfter = (row: HTMLElement) =>
        !cell || Boolean(cell.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
      return void focusRowElement(
        direction === "down" ? rows.find(isAfter) : rows.findLast((row) => !isAfter(row)),
      );
    }
    const day = rows[at]?.closest<HTMLElement>("[data-calendar-day]")?.dataset.calendarDay;
    const delta = direction === "right" ? 1 : -1;
    if (!day) return at < 0 && !isNarrow ? moveFocusedByDays(delta) : undefined;
    const target = cellRefs.current.get(addDays(day, delta));
    const neighbours = rowsIn(target ?? null);
    const place = rowsIn(cellRefs.current.get(day) ?? null).indexOf(rows[at] as HTMLElement);
    if (!focusRowElement(neighbours[place] ?? neighbours.at(-1))) moveFocusedByDays(delta);
  };
  const moveByKey = (id: string, direction: Direction): string | null => {
    const task = tasks.find((other) => other.id === id);
    if (!task || task.status === "done") return null;
    const day = addDays(task.day, { left: -1, right: 1, up: -7, down: 7 }[direction]);
    const last = addDays(viewStartRef.current, 34);
    if (day < viewStartRef.current || day > last) showStart(startOfWeek(day), day);
    moveTaskToDay.mutateAsync({ idOrKey: id, day }).catch((error: unknown) =>
      toast({
        title: "Could not reschedule task",
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:reschedule",
          title: (count) => `Could not reschedule ${count} tasks`,
        },
      }),
    );
    return `${task.identifier} moved to ${formatCalendarDay(day, tz)}`;
  };
  useTaskSurface({ place: "calendar", step, move: moveByKey, restoreFocus: kept.restore });

  const hotkeysEnabled = !isNarrow && !taskParam && !error;

  useHotkey("arrowleft", () => moveFocusedByDays(-1), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Previous day",
    group: "Calendar",
  });
  useHotkey("arrowright", () => moveFocusedByDays(1), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Next day",
    group: "Calendar",
  });
  useHotkey("arrowup", () => moveFocusedByDays(-7), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Previous week",
    group: "Calendar",
  });
  useHotkey("arrowdown", () => moveFocusedByDays(7), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Next week",
    group: "Calendar",
  });
  useHotkey("shift+arrowleft", () => moveFocusedByMonths(-1), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Previous month",
    group: "Calendar",
  });
  useHotkey("shift+arrowright", () => moveFocusedByMonths(1), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Next month",
    group: "Calendar",
  });
  useHotkey("shift+arrowup", () => moveFocusedByMonths(-1), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Previous month",
    group: "Calendar",
  });
  useHotkey("shift+arrowdown", () => moveFocusedByMonths(1), {
    enabled: hotkeysEnabled,
    priority: 150,
    description: "Next month",
    group: "Calendar",
  });
  useHotkey(
    "n",
    () => {
      if (taskParam) return;
      openQuickAdd(focusedDayRef.current);
    },
    {
      enabled: !isNarrow && !error,
      priority: 150,
      description: "New task on the focused day",
      group: "Calendar",
    },
  );
  const returnByKey = () => {
    const onDay = (document.activeElement as HTMLElement | null)?.dataset.calendarDay;
    returnToToday();
    if (onDay) requestAnimationFrame(() => cellRefs.current.get(today)?.focus({ preventScroll: true }));
  };
  useHotkey("t", returnByKey, {
    enabled: hotkeysEnabled && !isNarrow,
    priority: 150,
    description: "Go to today",
    group: "Calendar",
  });
  useHotkey(
    "o",
    () => {
      setDrawerOpen((open) => !open);
    },
    {
      enabled: hotkeysEnabled,
      priority: 150,
      description: "Toggle no date drawer",
      group: "Calendar",
    },
  );

  const rangeLabel = calendarRangeLabel(viewStart);
  const maxLines = Math.max(1, Math.floor((rowHeight - 32) / 22));

  const dayCell = (day: string, rowIndex: number, colIndex: number) => {
    const isToday = day === today;
    const entries = entriesOf(day);
    const dayTasks = entries.filter((entry) => !isGone(entry)).map((entry) => entry.item);
    const visibleCount = dayTasks.length > maxLines ? Math.max(0, maxLines - 1) : dayTasks.length;
    const visibleIds = new Set(dayTasks.slice(0, visibleCount).map((task) => task.id));
    const visible = entries.filter((entry) => isGone(entry) || visibleIds.has(entry.item.id));
    const hiddenCount = dayTasks.length - visibleCount;
    const isDropTarget = dropDay === day;
    const isFocused = keyboardFocus && day === focusedDay;
    const dayNumber = Number(day.slice(8, 10));
    const dayLabel = dayNumber === 1 ? formatMonthDay(day) : String(dayNumber);

    return (
      // biome-ignore lint/a11y/useSemanticElements: CSS grid cell, not a table cell
      <div
        key={day}
        role="gridcell"
        ref={(el) => {
          if (el) cellRefs.current.set(day, el);
          else cellRefs.current.delete(day);
        }}
        tabIndex={day === focusedDay ? 0 : -1}
        aria-label={formatCalendarDay(day, tz)}
        data-calendar-day={day}
        data-focused-day={day === focusedDay ? "true" : undefined}
        onFocus={(event) => {
          // From a task, the arrow keys go on from its day.
          focusedDayRef.current = day;
          setFocusedDay(day);
          if (event.target !== event.currentTarget) setKeyboardFocus(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) {
            event.preventDefault();
            openQuickAdd(day);
          }
        }}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest(
              "[data-calendar-task], button, input, [data-calendar-quick-add]",
            )
          ) {
            return;
          }
          openQuickAdd(day);
        }}
        onDragOver={(event) => {
          if (!dragRef.current) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (dropDay !== day) setDropDay(day);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (dropDay === day) setDropDay(null);
        }}
        onDrop={(event) => {
          event.preventDefault();
          const drag = dragRef.current;
          setDropDay(null);
          endDrag();
          if (drag) void handleMoveToDay(drag, day);
        }}
        className={cn(
          "@container flex min-h-0 min-w-0 flex-col overflow-hidden border-b border-r border-border p-1 text-left outline-none transition-colors duration-100",
          colIndex === 6 && "border-r-0",
          rowIndex === 4 && "border-b-0",
          isToday && "bg-accent-soft/35",
          isDropTarget && "bg-accent-soft ring-2 ring-inset ring-accent",
          isFocused && "ring-2 ring-inset ring-accent",
        )}
      >
        <div className="mb-1 flex h-5 shrink-0 items-center justify-between px-1">
          <span
            className={cn(
              "inline-flex h-5 min-w-5 items-center justify-center whitespace-nowrap rounded-full px-1 text-xs font-medium tabular-nums",
              isToday ? "bg-accent-solid font-semibold text-accent-ink" : "text-ink",
            )}
          >
            {dayLabel}
          </span>
        </div>

        {(quickAddDay === day || daysWithText.has(day)) && (
          <div className="mb-1 shrink-0">
            <CalendarQuickAdd
              day={day}
              isPicked={quickAddDay === day}
              onFocus={() => setQuickAddDay(day)}
              onDone={() => closeQuickAdd(day)}
            />
          </div>
        )}

        <div data-task-list className="min-h-0 space-y-0.5 overflow-hidden">
          {visible.map(({ item: task, state }) => (
            <CalendarTaskLine
              multiUser={multiUser}
              key={task.id}
              task={task}
              state={state}
              tinted={state !== "closing" && tinted.has(task.id)}
              tz={tz}
              timeFormat={timeFormat}
              stage={stageFor(task.boardId, task.stageId)}
              isDragging={draggingId === task.id}
              onOpen={() => openTask(task.identifier)}
              onDragStart={() =>
                beginDrag({
                  id: task.id,
                  identifier: task.identifier,
                  title: task.title,
                  fromDay: task.day,
                  dueAt: task.dueAt,
                  status: task.status,
                })
              }
              onDragEnd={endDrag}
            />
          ))}

          {hiddenCount > 0 && (
            <Popover open={openDay === day} onOpenChange={(open) => setOpenDay(open ? day : null)}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  onClick={(event) => event.stopPropagation()}
                  className="flex h-5 w-full cursor-pointer items-center rounded-[var(--radius-sm)] px-1 text-left text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink"
                >
                  +{hiddenCount} more
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[300px] space-y-1 p-2">
                <div className="flex items-center justify-between border-b border-border px-1 pb-1.5">
                  <span className="text-xs font-semibold text-ink">{formatCalendarDay(day, tz)}</span>
                  <span className="text-2xs tabular-nums text-ink-muted">{formatMonthDay(day)}</span>
                </div>
                <PopoverList>
                  {dayTasks.map((task) => (
                    <CalendarTaskLine
                      multiUser={multiUser}
                      key={task.id}
                      task={task}
                      tz={tz}
                      timeFormat={timeFormat}
                      stage={stageFor(task.boardId, task.stageId)}
                      fullTitle
                      isDragging={draggingId === task.id}
                      onOpen={() => {
                        setOpenDay(null);
                        openTask(task.identifier);
                      }}
                      onDragStart={() =>
                        beginDrag({
                          id: task.id,
                          identifier: task.identifier,
                          title: task.title,
                          fromDay: task.day,
                          dueAt: task.dueAt,
                          status: task.status,
                        })
                      }
                      onDragEnd={endDrag}
                    />
                  ))}
                </PopoverList>
              </PopoverContent>
            </Popover>
          )}
        </div>
      </div>
    );
  };

  const headerControls = (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5",
        isNarrow &&
          "border-b border-border bg-bg px-5 py-2 pointer-coarse:pr-[max(20px,env(safe-area-inset-right))] pointer-coarse:pl-[max(20px,env(safe-area-inset-left))]",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h1
          className={cn(
            "min-w-0 truncate font-semibold tracking-tight text-ink",
            isNarrow
              ? "text-base pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6"
              : "text-xl pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7",
          )}
        >
          {rangeLabel}
        </h1>
        {data && !isPlaceholderData && (
          <span className="shrink-0 text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {tasks.length} scheduled
          </span>
        )}
      </div>

      <div className="flex max-w-full shrink-0 items-center gap-1.5 max-sm:w-full pointer-coarse:gap-2">
        {multiUser && (
          <div className="min-w-0 max-sm:flex-1">
            <CalendarAssigneeFilter
              value={assigneeFilter}
              onChange={setAssigneeFilter}
              onClosedFocus={() => (isNarrow ? null : (cellRefs.current.get(focusedDayRef.current) ?? null))}
            />
          </div>
        )}
        <Button
          size="sm"
          variant="secondary"
          iconOnly
          aria-label="Previous week"
          title="Previous week (Shift: previous month)"
          onClick={(event) => moveView(event.shiftKey ? "month" : "week", -1)}
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!isNarrow && viewStart === currentWeekStart && focusedDay === today}
          onClick={returnToToday}
          title="Today (T)"
        >
          Today
        </Button>
        <Button
          size="sm"
          variant="secondary"
          iconOnly
          aria-label="Next week"
          title="Next week (Shift: next month)"
          onClick={(event) => moveView(event.shiftKey ? "month" : "week", 1)}
        >
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );

  return (
    <div ref={pageRef} className={cn("flex flex-col gap-3", !isNarrow && "h-full min-h-[600px]")}>
      {isNarrow ? <TopBarRow>{headerControls}</TopBarRow> : headerControls}

      {error && !data ? (
        <PageState
          title="Could not load the calendar."
          description="The server did not answer as expected."
          action={
            <Button variant="secondary" loading={isFetching} onClick={() => void refetch()}>
              Try again
            </Button>
          }
        />
      ) : isNarrow ? (
        <section className="space-y-2" aria-label="Agenda" aria-busy={isPlaceholderData}>
          {agendaDays.length === 0 ? (
            <PageState title="No tasks scheduled" description="Nothing due in this view." />
          ) : (
            agendaDays.map((day) => {
              const isToday = day === today;
              const entries = entriesOf(day);
              return (
                <section
                  key={day}
                  ref={(el) => {
                    if (el) agendaRefs.current.set(day, el);
                    else agendaRefs.current.delete(day);
                  }}
                  className={cn(
                    "rounded-[var(--radius-lg)] border bg-surface px-3 py-2",
                    isToday ? "border-accent/60" : "border-border",
                  )}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2 pointer-coarse:mb-1">
                    <span
                      className={cn(
                        "text-sm font-semibold pointer-coarse:text-[length:var(--tb-text-heading)]",
                        isToday ? "text-accent" : "text-ink",
                      )}
                    >
                      {formatCalendarDay(day, tz)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-2xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                        {formatMonthDay(day)}
                      </span>
                      <button
                        type="button"
                        data-quick-add-open
                        aria-label={`Add task on ${day}`}
                        onClick={() => openQuickAdd(day)}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-md)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
                      >
                        <Plus
                          className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                  </div>
                  {(quickAddDay === day || daysWithText.has(day)) && (
                    <div className="mb-2">
                      <CalendarQuickAdd
                        day={day}
                        isPicked={quickAddDay === day}
                        onFocus={() => setQuickAddDay(day)}
                        onDone={() => closeQuickAdd(day)}
                      />
                    </div>
                  )}
                  {entries.length === 0 ? (
                    <p className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                      No tasks due today.
                    </p>
                  ) : (
                    <div data-task-list className="space-y-0.5">
                      {entries.map(({ item: task, state }) => (
                        <CalendarTaskLine
                          multiUser={multiUser}
                          key={task.id}
                          task={task}
                          state={state}
                          tinted={state !== "closing" && tinted.has(task.id)}
                          tz={tz}
                          timeFormat={timeFormat}
                          stage={stageFor(task.boardId, task.stageId)}
                          heightClass="h-7 pointer-coarse:h-[var(--tb-row-h)]"
                          isDragging={draggingId === task.id}
                          onOpen={() => openTask(task.identifier)}
                          onDragStart={() =>
                            beginDrag({
                              id: task.id,
                              identifier: task.identifier,
                              title: task.title,
                              fromDay: task.day,
                              dueAt: task.dueAt,
                              status: task.status,
                            })
                          }
                          onDragEnd={endDrag}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </section>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3">
          <div
            ref={gridWrapRef}
            aria-busy={isPlaceholderData}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface"
          >
            {/* biome-ignore lint/a11y/useSemanticElements: CSS grid keeps the weekend columns at 70% width */}
            <div
              role="grid"
              aria-label={rangeLabel}
              className="grid min-h-[552px] flex-1"
              style={{
                gridTemplateColumns: GRID_COLUMNS,
                gridTemplateRows: "auto repeat(5, minmax(104px, 1fr))",
              }}
            >
              {WEEKDAYS.map((weekday, index) => (
                // biome-ignore lint/a11y/useSemanticElements: styled CSS grid header
                // biome-ignore lint/a11y/useFocusableInteractive: column headers are not interactive
                <div
                  key={weekday}
                  role="columnheader"
                  className={cn(
                    "border-b border-border bg-surface-subtle/60 px-2 py-1.5 text-left text-xs font-medium text-ink-muted",
                    index < 6 && "border-r border-border",
                  )}
                >
                  {weekday}
                </div>
              ))}
              {displayGrid.weeks.map((week, rowIndex) =>
                week.map((day, colIndex) => dayCell(day, rowIndex, colIndex)),
              )}
            </div>
          </div>

          {drawerOpen ? (
            <aside
              aria-label="No date tasks"
              className="flex w-60 shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface"
            >
              <div className="flex h-8 shrink-0 items-center justify-between border-b border-border px-2">
                <span className="text-xs font-medium text-ink">No date</span>
                <button
                  type="button"
                  aria-label="Close no date drawer"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-md)] text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              <div data-task-list className="@container min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1">
                {noDatePending ? (
                  <div className="flex items-center gap-2 px-2 py-3 text-xs text-ink-muted">
                    <Spinner size="sm" />
                    <span>Loading…</span>
                  </div>
                ) : entriesOf(NO_DATE).length === 0 ? (
                  <p className="px-2 py-3 text-xs text-ink-muted">No undated tasks.</p>
                ) : (
                  entriesOf(NO_DATE).map(({ item: task, state }) => (
                    <CalendarTaskLine
                      multiUser={multiUser}
                      key={task.id}
                      task={task}
                      state={state}
                      tinted={state !== "closing" && tinted.has(task.id)}
                      tz={tz}
                      timeFormat={timeFormat}
                      stage={stageFor(task.boardId, task.stageId)}
                      heightClass="h-7"
                      isDragging={draggingId === task.id}
                      onOpen={() => openTask(task.identifier)}
                      onDragStart={() =>
                        beginDrag({
                          id: task.id,
                          identifier: task.identifier,
                          title: task.title,
                          fromDay: null,
                          dueAt: task.dueAt,
                          status: task.status,
                        })
                      }
                      onDragEnd={endDrag}
                    />
                  ))
                )}
              </div>
              <div className="shrink-0 border-t border-border px-2 py-1.5 text-2xs text-ink-muted">
                Drag a task onto a day
              </div>
            </aside>
          ) : (
            <button
              type="button"
              aria-label="Open no date tasks"
              title="No date (O)"
              onClick={() => setDrawerOpen(true)}
              className="flex w-7 shrink-0 cursor-pointer flex-col items-center gap-2 rounded-[var(--radius-lg)] border border-border bg-surface py-2 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <CalendarIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="text-2xs font-medium [writing-mode:vertical-rl]">No date</span>
              <Kbd variant="plain">o</Kbd>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
