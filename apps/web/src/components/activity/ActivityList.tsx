import { useRouterState } from "@tanstack/react-router";
import { defaultRangeExtractor, type Range, useVirtualizer } from "@tanstack/react-virtual";
import type { ActivityFeedEntry } from "@taskboard/client";
import { ArrowUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { entryKey, type FeedRow, feedRows, holdBack } from "../../lib/activityFeed";
import { dayKey, formatCalendarDay, type TimeFormat } from "../../lib/date";
import { useHotkey } from "../../lib/hotkeys";
import { useOpenTask } from "../../lib/useOpenTask";
import { Button, Spinner } from "../../ui";
import { useNow } from "../board/useNow";
import type { OpenedParts } from "../history/ChangeSummary";
import { ActivityEntryRow } from "./ActivityEntryRow";

const HEADING_HEIGHT = 36;
const ESTIMATES: Record<FeedRow["type"], number> = { day: HEADING_HEIGHT, new: 24, entry: 56 };
/** Below this, the list counts as being at its top. */
const TOP_PX = 8;
/** An entry counts as shown once this much of it is on screen. */
const SHOWN_PX = 28;
/** How long entries have to be on screen before they count as shown. */
const SHOWN_AFTER_MS = 500;
/** Entries left below the screen when the next page is requested. */
const LOAD_AHEAD = 15;

export type ShownRange = { first: number; last: number };

export function ActivityList({
  entries,
  since,
  tz,
  timeFormat,
  showBoard,
  hasMore,
  moreFailed,
  onLoadMore,
  onShown,
}: {
  entries: ActivityFeedEntry[];
  /** Agents' changes after this are new. */
  since: string | null;
  tz: string;
  timeFormat: TimeFormat;
  showBoard: boolean;
  hasMore: boolean;
  moreFailed: boolean;
  onLoadMore: () => void;
  /** The entries that have been on screen so far; called again whenever that or the entries change. */
  onShown: (shown: ActivityFeedEntry[], range: ShownRange) => void;
}) {
  const { openTask } = useOpenTask();
  const openTaskKey = useRouterState({
    select: (s) => (s.location.search as { task?: string }).task?.toUpperCase(),
  });
  const today = dayKey(useNow(), tz);

  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scroller = useCallback(() => rootRef.current?.closest("main") ?? null, []);

  // While someone reads further down, or has the keyboard in the list, new entries wait above.
  const [held, setHeld] = useState<ActivityFeedEntry[] | null>(null);
  const { shown, waiting } = useMemo(() => holdBack(held, entries), [held, entries]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const updateHold = useCallback(() => {
    const isReading =
      (scroller()?.scrollTop ?? 0) > TOP_PX || Boolean(listRef.current?.contains(document.activeElement));
    setHeld((current) => (isReading ? (current ?? shownRef.current) : null));
  }, [scroller]);
  const showWaiting = () => {
    const main = scroller();
    // Arriving at the top lets them in. Doing both at once would make the list hold its old position.
    if (main && main.scrollTop > 0) main.scrollTop = 0;
    else setHeld(null);
  };

  const rows = useMemo(() => feedRows(shown, tz, since), [shown, tz, since]);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const focusedIndex = useMemo(
    () => (focusedKey ? rows.findIndex((row) => row.type === "entry" && row.key === focusedKey) : -1),
    [rows, focusedKey],
  );

  const [scrollMargin, setScrollMargin] = useState(0);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: scroller,
    estimateSize: (index) => ESTIMATES[rows[index]?.type ?? "entry"],
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    scrollMargin,
    scrollPaddingStart: HEADING_HEIGHT,
    scrollPaddingEnd: 8,
    // The focused entry stays in the page, so the keyboard never loses its place.
    rangeExtractor: useCallback(
      (range: Range) => {
        const indexes = defaultRangeExtractor(range);
        return focusedIndex < 0 || indexes.includes(focusedIndex)
          ? indexes
          : [...indexes, focusedIndex].sort((a, b) => a - b);
      },
      [focusedIndex],
    ),
  });

  useLayoutEffect(() => {
    const main = scroller();
    const list = listRef.current;
    if (!main || !list) return;
    const measure = () =>
      setScrollMargin(
        Math.round(list.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [scroller]);

  // ---- What has been on screen ----
  const rangeRef = useRef<{ first: string; last: string } | null>(null);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;
  const timerRef = useRef<number | undefined>(undefined);
  const noteShown = useCallback(() => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      const main = scroller();
      if (!main || document.visibilityState !== "visible" || main.inert) return;
      const box = main.getBoundingClientRect();
      const keys: string[] = [];
      for (const el of listRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? []) {
        const { top, bottom } = el.getBoundingClientRect();
        if (Math.min(bottom, box.bottom) - Math.max(top, box.top) >= SHOWN_PX)
          keys.push(el.dataset.entry ?? "");
      }
      const list = shownRef.current;
      const indexOf = (key: string | undefined) => list.findIndex((entry) => entryKey(entry) === key);
      const visible = keys.map(indexOf).filter((index) => index >= 0);
      if (visible.length === 0) return;
      const before = [rangeRef.current?.first, rangeRef.current?.last]
        .map(indexOf)
        .filter((index) => index >= 0);
      // Whatever lies between two entries that were on screen has been scrolled past.
      const first = Math.min(...visible, ...before);
      const last = Math.max(...visible, ...before);
      const [firstEntry, lastEntry] = [list[first], list[last]];
      if (firstEntry && lastEntry)
        rangeRef.current = { first: entryKey(firstEntry), last: entryKey(lastEntry) };
      onShownRef.current(list, { first, last });
    }, SHOWN_AFTER_MS);
  }, [scroller]);

  useEffect(() => {
    const main = scroller();
    if (!main) return;
    const onScroll = () => {
      updateHold();
      noteShown();
    };
    updateHold();
    main.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", noteShown);
    return () => {
      window.clearTimeout(timerRef.current);
      main.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", noteShown);
    };
  }, [scroller, updateHold, noteShown]);

  // On a phone the pane covers the list, so closing it shows the entries again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are what change what is on screen
  useEffect(noteShown, [noteShown, shown, since, openTaskKey]);

  // ---- Endless scroll ----
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? 0;
  useEffect(() => {
    if (hasMore && !moreFailed && lastIndex >= rows.length - LOAD_AHEAD) onLoadMore();
  }, [hasMore, moreFailed, lastIndex, rows.length, onLoadMore]);

  // ---- Keyboard ----
  const focusRow = (key: string, index: number) => {
    setFocusedKey(key);
    virtualizer.scrollToIndex(index);
    const focus = (triesLeft: number) => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-activity-row="${key}"]`);
      if (el) el.focus({ preventScroll: true });
      else if (triesLeft > 0) requestAnimationFrame(() => focus(triesLeft - 1));
    };
    focus(5);
  };
  const moveFocus = (delta: 1 | -1) => {
    let index = focusedIndex;
    if (index < 0) {
      const top = scroller()?.scrollTop ?? 0;
      const firstVisible = items.find((item) => item.end > top + HEADING_HEIGHT)?.index ?? 0;
      index = firstVisible - 1;
      delta = 1;
    }
    for (index += delta; index >= 0 && index < rows.length; index += delta) {
      const row = rows[index];
      if (row?.type === "entry") return focusRow(row.key, index);
    }
  };
  useHotkey("j", () => moveFocus(1), { description: "Next change", group: "Activity" });
  useHotkey("k", () => moveFocus(-1), { description: "Previous change", group: "Activity" });

  // Only the entry that was chosen is marked; its task can have many more.
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const openEntry = useCallback(
    (key: string, identifier: string) => {
      setOpenedKey(key);
      openTask(identifier);
    },
    [openTask],
  );

  const openedRef = useRef(new Map<string, OpenedParts>());
  const openedOf = (key: string) => {
    const known = openedRef.current.get(key);
    if (known) return known;
    const parts: OpenedParts = {};
    openedRef.current.set(key, parts);
    return parts;
  };

  const tabStop = focusedIndex >= 0 ? focusedKey : (rows.find((row) => row.type === "entry")?.key ?? null);
  const topRow = rows[virtualizer.range?.startIndex ?? 0];
  const topDay =
    topRow?.type === "new" ? rows.slice(0, rows.indexOf(topRow)).findLast((row) => "day" in row) : topRow;

  return (
    <div ref={rootRef} className="relative">
      <div className="pointer-events-none sticky -top-3 z-20 flex h-0 justify-center" aria-live="polite">
        {waiting > 0 && (
          <Button
            size="sm"
            variant="primary"
            onClick={showWaiting}
            className="tb-fade-in pointer-events-auto rounded-full shadow-[var(--tb-shadow-pop)]"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            {waiting} new {waiting === 1 ? "change" : "changes"}
          </Button>
        )}
      </div>
      {/* The day of the topmost entry stays in view, past the padding of the page. It lies exactly over the heading in the list. */}
      <div aria-hidden="true" className="pointer-events-none sticky -top-5 z-10 h-0">
        {topDay && "day" in topDay && <DayHeading label={dayLabel(topDay.day, today)} />}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: rows are positioned, and headings lie between them */}
      <div
        ref={listRef}
        role="list"
        aria-label="Changes"
        onFocus={updateHold}
        onBlur={() => requestAnimationFrame(updateHold)}
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {items.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <div
              key={row.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              data-entry={row.type === "entry" ? row.key : undefined}
              role={row.type === "entry" ? "listitem" : "presentation"}
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
            >
              {row.type === "day" ? (
                <DayHeading label={dayLabel(row.day, today)} />
              ) : row.type === "new" ? (
                <NewDivider />
              ) : (
                <ActivityEntryRow
                  entry={row.entry}
                  rowKey={row.key}
                  isNew={row.isNew}
                  isOpen={row.key === openedKey && row.entry.task.identifier === openTaskKey}
                  isTabStop={row.key === tabStop}
                  showBoard={showBoard}
                  tz={tz}
                  timeFormat={timeFormat}
                  opened={openedOf(row.key)}
                  onOpen={openEntry}
                  onFocusRow={setFocusedKey}
                />
              )}
            </div>
          );
        })}
      </div>
      {moreFailed ? (
        <div className="flex h-10 items-center gap-2 pl-5 text-xs text-ink-secondary">
          <span>Could not load earlier changes.</span>
          <Button size="sm" onClick={onLoadMore}>
            Try again
          </Button>
        </div>
      ) : (
        hasMore && (
          <div className="flex h-10 items-center pl-5">
            <Spinner size="sm" label="Loading earlier changes" />
          </div>
        )
      )}
    </div>
  );
}

function DayHeading({ label }: { label: string }) {
  return (
    <h2 className="flex h-9 items-end bg-bg pb-2 pl-5 text-xs font-semibold text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
      {label}
    </h2>
  );
}

/** Below the last change that is new since the last visit. */
function NewDivider() {
  return (
    <div className="flex h-6 items-center gap-2 pr-3 pl-5 text-2xs font-medium text-accent pointer-coarse:text-[length:var(--tb-text-secondary)]">
      <span className="flex items-center gap-1">
        <ArrowUp className="h-3 w-3" aria-hidden="true" />
        New
      </span>
      <span aria-hidden="true" className="h-px flex-1 bg-accent/35" />
    </div>
  );
}

/** `today` is a day in the owner's time zone, so noon UTC of it names the same day everywhere. */
function dayLabel(day: string, today: string): string {
  return formatCalendarDay(day, "UTC", new Date(`${today}T12:00:00Z`));
}
