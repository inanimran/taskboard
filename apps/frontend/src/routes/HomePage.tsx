import type { HomeTaskGroups } from "@taskboard/client";
import { ChevronRight } from "lucide-react";
import { type CSSProperties, Fragment, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  useAgentChanges,
  useBoards,
  useCreateBoard,
  useDayRing,
  useHome,
  useMultiUser,
  useNextDatedTask,
  useSettings,
  useTaskStages,
  useTokens,
} from "../api/hooks";
import { useTopBar } from "../components/AppShell";
import { useNow } from "../components/board/useNow";
import { DayRing } from "../components/DayRing";
import { AgentReview, type AgentReviewHandle } from "../components/home/AgentReview";
import { AssignedToYou } from "../components/home/AssignedToYou";
import { Collapse } from "../components/home/Collapse";
import { HomeTaskRow, type RowHandlers } from "../components/home/HomeTaskRow";
import {
  dateCell,
  type HomeSectionKey,
  type HomeTask,
  type QuickDay,
  quickDaysFor,
  sortSection,
} from "../components/home/homeDates";
import { NeedsYou } from "../components/home/NeedsYou";
import { Reminders } from "../components/home/Reminders";
import { CARD, SectionHeading } from "../components/home/SectionHeading";
import { useMoveToDay } from "../components/home/useMoveToDay";
import { useNesting } from "../components/home/useNesting";
import { ROWS, type RowFocus, rowKeyOf, useRowFocus } from "../components/home/useRowFocus";
import { HomeQuickAdd } from "../components/quick-add/HomeQuickAdd";
import { FirstRun } from "../components/states/FirstRun";
import { NothingDueToday } from "../components/states/NothingDueToday";
import { PageState } from "../components/states/PageState";
import { openTaskMenu } from "../components/task-keys/openTaskMenu";
import { cn } from "../lib/cn";
import { addDays, dayKey, formatDue, isDateOnly, quickDueDay, safeTimezone, timeFormatOf } from "../lib/date";
import { ringText } from "../lib/dayRing";
import { useHotkey } from "../lib/hotkeys";
import { idColumnWidth } from "../lib/idColumn";
import { type Entry, isGone } from "../lib/settling";
import { followTask, isInPane, useKeptFocus, useTaskSurface } from "../lib/taskFocus";
import { useContainerBelow } from "../lib/useMediaQuery";
import { useOpenTask } from "../lib/useOpenTask";
import { useSettling } from "../lib/useSettling";
import { useTaskCompletion } from "../lib/useTaskCompletion";
import { Button, Kbd, Skeleton } from "../ui";
import { groupHomeTasks } from "./homeRows";

const SECTIONS: ReadonlyArray<{ key: HomeSectionKey; title: string }> = [
  { key: "overdue", title: "Overdue" },
  { key: "today", title: "Today" },
  { key: "upcoming", title: "Next 7 days" },
  { key: "noDate", title: "No date" },
  { key: "doneToday", title: "Done today" },
];
const SECTION_LIMIT = 12;
const NARROW_OVERDUE_LIMIT = 5;
const NO_TASKS: HomeTask[] = [];
const NO_ASSIGNED: HomeTask[] = [];
const NO_QUESTIONS: NonNullable<HomeTaskGroups["needsYou"]> = [];
const NO_SECTIONS = {};

const dateTitle = (now: Date, tz: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);

export function HomePage() {
  useTopBar("Home");
  const now = useNow();
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const today = dayKey(now, tz);
  const { data: home, error, refetch, isFetching } = useHome();
  const agentChanges = useAgentChanges();
  const { data: boards } = useBoards();
  const ring = useDayRing();
  const text = ring && ringText(ring);

  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const narrow = useContainerBelow(rootRef, 28);
  const focus = useRowFocus(rootRef);
  // Both at once, so the agent line doesn't push the tasks down a moment later.
  const ready = Boolean(home && settings) && !agentChanges.isPending;
  const firstRun = useFirstRun(boards?.length);
  useFreshDay(home, now, today, refetch);

  return (
    <div
      ref={rootRef}
      className="@container/home mx-auto max-w-3xl pb-8 [--home-row:32px] pointer-coarse:[--home-row:44px]"
    >
      <header className="mb-4 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        {settings ? (
          <h1
            ref={titleRef}
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight text-ink outline-none pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7"
          >
            {dateTitle(now, tz)}
          </h1>
        ) : (
          <Skeleton className="h-7 w-56" />
        )}
        {ring && (
          <span className="flex h-7 items-center gap-2 text-xs text-ink-secondary tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
            <DayRing day={ring} />
            {text}
          </span>
        )}
      </header>

      {firstRun.show && (
        <FirstRun
          onCreateBoard={firstRun.createBoard}
          showConnectAgent={firstRun.needsAgent}
          className={boards?.length ? "mb-4" : "mt-6"}
        />
      )}
      {boards?.length !== 0 && (
        <HomeContents
          home={ready ? home : undefined}
          failed={!home && error !== null}
          retrying={isFetching}
          onRetry={() => void refetch()}
          agentChanges={agentChanges.data}
          focus={focus}
          rootRef={rootRef}
          titleRef={titleRef}
          narrow={narrow}
          tz={tz}
          timeFormat={timeFormat}
          now={now}
          today={today}
        />
      )}
    </div>
  );
}

/** The first steps stay until this visit ends, so creating the board doesn't take the second one away. */
function useFirstRun(boardCount: number | undefined) {
  const [started, setStarted] = useState(false);
  if (boardCount === 0 && !started) setStarted(true);
  const createBoard = useCreateBoard();
  const { data: tokens } = useTokens({ enabled: started });
  return {
    show: started,
    needsAgent: tokens?.length === 0,
    createBoard: (input: { name: string; stages: string[]; idempotencyKey?: string }) =>
      createBoard.mutateAsync(input),
  };
}

/** Fetches Home again when the day ends or a timed task falls due, without waiting for a change. */
function useFreshDay(home: HomeTaskGroups | undefined, now: Date, today: string, refetch: () => unknown) {
  const dayRef = useRef(today);
  const fallenDue = home?.today.some(
    ({ dueAt }) => dueAt && !isDateOnly(dueAt) && Date.parse(dueAt) < now.getTime(),
  );
  useEffect(() => {
    const newDay = dayRef.current !== today;
    dayRef.current = today;
    if (newDay || fallenDue) void refetch();
  }, [today, fallenDue, refetch]);
}

function HomeContents({
  home,
  failed,
  retrying,
  onRetry,
  agentChanges,
  focus,
  rootRef,
  titleRef,
  narrow,
  tz,
  timeFormat,
  now,
  today,
}: {
  home: HomeTaskGroups | undefined;
  failed: boolean;
  retrying: boolean;
  onRetry: () => void;
  agentChanges: Parameters<typeof AgentReview>[0]["changes"];
  focus: RowFocus;
  rootRef: RefObject<HTMLElement | null>;
  titleRef: RefObject<HTMLElement | null>;
  narrow: boolean;
  tz: string;
  timeFormat: ReturnType<typeof timeFormatOf>;
  now: Date;
  today: string;
}) {
  const { openTask } = useOpenTask();
  const multiUser = useMultiUser();
  const complete = useTaskCompletion();
  const move = useMoveToDay(tz);
  const nesting = useNesting();
  const stages = useTaskStages();
  const reviewRef = useRef<AgentReviewHandle>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<HomeSectionKey>>(() => new Set());
  const [doneOpen, setDoneOpen] = useState<boolean | null>(null);
  // What is there when the page opens just is there; what comes later opens.
  const [appear, setAppear] = useState(false);
  const loaded = home !== undefined;
  useEffect(() => setAppear(loaded), [loaded]);

  // Decided once: finishing the last task of the day must not open a list below it.
  if (home && doneOpen === null) setDoneOpen(home.overdue.length + home.today.length === 0);

  const sorted = useMemo(
    () =>
      home &&
      (Object.fromEntries(SECTIONS.map(({ key }) => [key, sortSection(key, home[key], tz)])) as Record<
        HomeSectionKey,
        HomeTask[]
      >),
    [home, tz],
  );
  const settled = useSettling<HomeTask>(sorted ?? NO_SECTIONS, { resetKey: String(loaded) });
  const { shown } = settled;
  const kept = useKeptFocus(rootRef, { selector: ROWS, keyOf: rowKeyOf, fallbackRef: titleRef });
  useTaskSurface({
    place: "home",
    pointed: () => {
      const key = focus.target();
      return key?.startsWith("task:") ? key.slice("task:".length) : null;
    },
    step: (direction) => {
      // From nowhere, back to the row that last had the focus.
      if (!focus.target() && kept.restore()) return;
      focus.move(direction === "down" ? 1 : -1);
    },
    restoreFocus: kept.restore,
  });
  const reminders = useMemo(
    () =>
      home?.reminders?.filter((t) => t.status === "open" && t.remindedAt !== null && !t.reminderSeenAt) ??
      NO_TASKS,
    [home?.reminders],
  );
  const questions = useMemo(() => home?.needsYou ?? NO_QUESTIONS, [home?.needsYou]);
  const assignedToYou = useMemo(
    () => (multiUser ? (home?.assignedToYou ?? NO_ASSIGNED) : NO_ASSIGNED),
    [home?.assignedToYou, multiUser],
  );
  const idColumn = useMemo(
    () => idColumnWidth(SECTIONS.flatMap(({ key }) => (shown[key] ?? []).map(({ item }) => item.identifier))),
    [shown],
  );

  const moveToQuickDay = (task: HomeTask, day: QuickDay) => {
    if (task.status !== "done") move.moveOne(task, quickDueDay(day, new Date(), tz));
  };
  const allToToday = () => {
    if (!sorted?.overdue.length) return;
    const first = sorted.overdue[0] as HomeTask;
    focus.focusKey(`task:${first.id}`);
    followTask(first.id);
    move.moveMany(sorted.overdue, quickDueDay("today", new Date(), tz));
  };

  const current = { complete, moveToQuickDay, openTask, toggleNested: nesting.toggle };
  const currentRef = useRef(current);
  currentRef.current = current;
  const { rowProps, onPointerMove } = focus;
  const onFocusRef = useRef(rowProps);
  onFocusRef.current = rowProps;
  const handlers = useMemo<RowHandlers>(
    () => ({
      open: (task) => currentRef.current.openTask(task.identifier),
      toggleDone: (task, done) => currentRef.current.complete(task, done),
      moveTo: (task, day) => currentRef.current.moveToQuickDay(task, day),
      pickDate: (task) => openTaskMenu("date", task.id),
      toggleNested: (task) => currentRef.current.toggleNested(task.id),
      rowProps: {
        onFocus: (event) => onFocusRef.current.onFocus(event),
        onBlur: () => onFocusRef.current.onBlur(),
      },
      onPointerMove,
    }),
    [onPointerMove],
  );

  // The keys of a task are in `TaskKeys`; these are Home's own.
  useHomeKey("shift+t", allToToday, "Move all overdue tasks to today");
  useHomeKey("a", () => reviewByKey(), "Review what agents changed, then mark it seen");
  useHomeKey(
    "r",
    () => {
      const key = focus.target();
      if (key?.startsWith("entry:")) reviewRef.current?.reply(key);
    },
    "Reply to an agent in the review",
  );
  function reviewByKey() {
    reviewRef.current?.advance();
    // Onto the first entry when it opened, back to the tasks when it closed.
    window.setTimeout(() => focus.focusFirst(), 0);
  }

  // Finished rows still count while they are on screen.
  const nothingDue = Boolean(home) && [...(shown.overdue ?? []), ...(shown.today ?? [])].every(isClosing);
  const nextTask = useNextDatedTask(addDays(today, 1), nothingDue && home?.upcoming.length === 0);

  return (
    <>
      <HomeQuickAdd />
      {!home || !sorted ? (
        failed && (
          <PageState
            title="Could not load your tasks."
            description="The server did not answer as expected."
            action={
              <Button variant="secondary" loading={retrying} onClick={onRetry}>
                Try again
              </Button>
            }
            className="pt-2"
          />
        )
      ) : (
        <>
          <Reminders
            reminders={reminders}
            tz={tz}
            timeFormat={timeFormat}
            now={now}
            appear={appear}
            multiUser={multiUser}
            onOpen={(task) => openTask(task.identifier)}
            onTomorrow={(task) => move.moveOne(task, quickDueDay("tomorrow", new Date(), tz))}
          />
          <NeedsYou
            questions={questions}
            tz={tz}
            timeFormat={timeFormat}
            now={now}
            appear={appear}
            onOpen={(task) => openTask(task.identifier)}
          />
          {multiUser && (
            <AssignedToYou
              assigned={assignedToYou}
              now={now}
              appear={appear}
              onOpen={(task) => openTask(task.identifier)}
            />
          )}
          <AgentReview
            ref={reviewRef}
            changes={agentChanges}
            tz={tz}
            timeFormat={timeFormat}
            now={now}
            appear={appear}
            focus={focus}
            onOpen={openTask}
          />

          <div onPointerLeave={focus.clearHover} style={{ "--id-column": idColumn } as CSSProperties}>
            {SECTIONS.map(({ key, title }) => {
              const entries = shown[key] ?? [];
              const nothing = key === "today" && (
                <Collapse key="nothing" open={nothingDue}>
                  <NothingDueToday
                    ring={<DayRing day={{ done: 0, total: 0, fraction: 1, quiet: true }} />}
                    // Within a week it is the first row right below.
                    nextTask={
                      home.upcoming.length === 0 && nextTask
                        ? {
                            identifier: nextTask.identifier,
                            title: nextTask.title ?? "Untitled task",
                            dueLabel: formatDue(nextTask.dueAt, { tz, timeFormat, now }) ?? "",
                            onOpen: () => openTask(nextTask.identifier),
                          }
                        : null
                    }
                    className="pb-6"
                  />
                </Collapse>
              );
              if (entries.length === 0) return nothing || null;
              const count = home.counts[key];
              const isDone = key === "doneToday";
              const isOpen = !isDone || doneOpen === true;
              const isLeaving = entries.every(isClosing);
              const live = entries.filter((entry) => !isGone(entry)).length;
              const narrowOverdue = narrow && key === "overdue";
              const limit =
                narrowOverdue && live - NARROW_OVERDUE_LIMIT >= 2 ? NARROW_OVERDUE_LIMIT : SECTION_LIMIT;
              const hidden = live - limit;
              const canShowMore = !expanded.has(key) && hidden > 0 && (!narrowOverdue || hidden >= 2);
              return (
                <Fragment key={key}>
                  {nothing}
                  {/* A section that its last task leaves, or a first one opens, moves as a whole. */}
                  <Collapse
                    open={!isLeaving}
                    appear={appear && entries.every((entry) => entry.state === "opening")}
                    className="-mx-1"
                  >
                    <section aria-label={title} className="px-1 pb-6">
                      <SectionHeading
                        title={
                          isDone ? (
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={() => setDoneOpen(!isOpen)}
                              className="flex cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] pointer-coarse:min-h-[var(--tb-hit-sm)]"
                            >
                              {title}
                              <ChevronRight
                                className={cn(
                                  "h-3.5 w-3.5 text-ink-muted transition-transform duration-[120ms] ease-out",
                                  isOpen && "rotate-90",
                                )}
                                aria-hidden="true"
                              />
                            </button>
                          ) : (
                            title
                          )
                        }
                        count={count}
                        tone={key === "overdue" ? "danger" : undefined}
                        note={count > live && live > 0 ? `newest ${live} shown` : undefined}
                        action={
                          key === "overdue" ? (
                            <Button size="sm" variant="ghost" onClick={allToToday}>
                              Move all to today
                              <span
                                aria-hidden="true"
                                className="flex gap-1 @max-md/home:hidden pointer-coarse:hidden"
                              >
                                <Kbd variant="plain">shift+t</Kbd>
                              </span>
                            </Button>
                          ) : undefined
                        }
                      />
                      {isOpen && (
                        <TaskList
                          section={key}
                          entries={expanded.has(key) ? entries : firstEntries(entries, limit)}
                          moving={!isLeaving}
                          nesting={nesting}
                          stages={stages}
                          activeKey={focus.active}
                          tinted={settled.tinted}
                          handlers={handlers}
                          tz={tz}
                          timeFormat={timeFormat}
                          now={now}
                          multiUser={multiUser}
                        />
                      )}
                      {isOpen && canShowMore && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="mt-1"
                          onClick={() => setExpanded((current) => new Set(current).add(key))}
                        >
                          Show {hidden} more
                        </Button>
                      )}
                    </section>
                  </Collapse>
                </Fragment>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

function TaskList({
  section,
  entries,
  moving,
  nesting,
  stages,
  activeKey,
  tinted,
  handlers,
  tz,
  timeFormat,
  now,
  multiUser,
}: {
  section: HomeSectionKey;
  entries: Array<Entry<HomeTask>>;
  /** False while the whole section closes: then its rows don't as well. */
  moving: boolean;
  nesting: ReturnType<typeof useNesting>;
  stages: ReturnType<typeof useTaskStages>;
  activeKey: string | null;
  tinted: ReadonlyMap<string, number>;
  handlers: RowHandlers;
  tz: string;
  timeFormat: ReturnType<typeof timeFormatOf>;
  now: Date;
  multiUser: boolean;
}) {
  const tasks = entries.map(({ item }) => item);
  const states = new Map(entries.map(({ item, state }) => [item.id, state]));
  const rows = groupHomeTasks(tasks, nesting);
  const ids = new Set(tasks.map((task) => task.id));
  const parents = new Set(tasks.map((task) => task.parentTaskId).filter((id) => id && ids.has(id)));
  return (
    <ul data-task-list className={cn(CARD, "divide-y divide-border")}>
      {rows.map((row, index) => {
        const { task } = row;
        const state = states.get(task.id);
        return (
          <HomeTaskRow
            key={task.id}
            row={row}
            stage={stages.stageFor(task.boardId, task.stageId)}
            stageLoading={stages.isStageLoading(task.boardId, task.stageId)}
            date={dateCell(section, task, rows[index - 1]?.task, { tz, timeFormat, now })}
            datePrefix={section === "overdue" ? "Overdue: " : undefined}
            active={activeKey === `task:${task.id}`}
            quickDays={task.status === "done" ? "" : quickDaysFor(task.dueAt, now, tz).join(",")}
            hasNested={parents.has(task.id)}
            nestedOpen={!nesting.collapsedIds.has(task.id)}
            animation={row.closing ? "tb-row-close" : row.animateIn ? "tb-row-open" : undefined}
            state={moving || state === "held" ? state : state && "held"}
            tinted={tinted.has(task.id) && state !== "held" && state !== "closing"}
            handlers={handlers}
            multiUser={multiUser}
          />
        );
      })}
    </ul>
  );
}

const isClosing = (entry: Entry<HomeTask>) => entry.state === "closing";

/** The first rows of a section. When one of them closes, the next one opens at the end in the same time. */
function firstEntries(entries: Array<Entry<HomeTask>>, limit: number): Array<Entry<HomeTask>> {
  const shown: Array<Entry<HomeTask>> = [];
  let closing = 0;
  let staying = 0;
  for (const entry of entries) {
    if (isClosing(entry)) {
      closing += 1;
      shown.push(entry);
      continue;
    }
    if (staying === limit) break;
    staying += 1;
    const isRevealed = staying > limit - closing;
    shown.push(isRevealed && !entry.state ? { ...entry, state: "opening" } : entry);
  }
  return shown;
}

const HOME_PRIORITY = 90;
/** A key of Home. It stays out of the way while the focus is in the task pane. */
function useHomeKey(combo: string, run: () => void, description: string) {
  useHotkey(combo, (event) => void (!event.repeat && run()), {
    priority: HOME_PRIORITY,
    when: () => !isInPane(document.activeElement),
    description,
    group: "Home",
  });
}
