import { Calendar, Ellipsis } from "lucide-react";
import { memo, type PointerEvent, useRef } from "react";
import { cn } from "../../lib/cn";
import type { Entry } from "../../lib/settling";
import { ariaKeysFor, keyOf } from "../../lib/taskKeys";
import type { HomeRow } from "../../routes/homeRows";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Kbd,
  Tooltip,
} from "../../ui";
import { UnassignedIcon } from "../Avatar";
import { PriorityIcon, SubtaskProgressButton } from "../board/TaskMeta";
import type { TaskStage } from "../StageIcon";
import { CompleteButton } from "../task-pane/CompleteButton";
import type { HomeTask, QuickDay } from "./homeDates";
import { ROW_ATTRIBUTE, type RowFocus } from "./useRowFocus";

const INDENT = 16;
/** Row padding on the left, which the lines of nested rows start from. */
const PADDING = 8;
const lineLeft = (level: number) => PADDING + level * INDENT + 7;

export const QUICK_DAYS: Record<QuickDay, { label: string; key: string }> = {
  today: { label: "Today", key: keyOf("today") },
  tomorrow: { label: "Tomorrow", key: keyOf("tomorrow") },
  "next-week": { label: "Next week", key: keyOf("nextWeek") },
};

/** What a row can ask for. The same object on every render, so rows that didn't change don't render. */
export type RowHandlers = {
  open: (task: HomeTask) => void;
  toggleDone: (task: HomeTask, done: boolean) => void;
  moveTo: (task: HomeTask, day: QuickDay) => void;
  pickDate: (task: HomeTask) => void;
  toggleNested: (task: HomeTask) => void;
  rowProps: RowFocus["rowProps"];
  onPointerMove: (event: PointerEvent<HTMLElement>, key: string) => void;
};

export interface HomeTaskRowProps {
  row: HomeRow<HomeTask>;
  /** Null for subtasks and unstaged tasks, which get a plain ring. */
  stage: TaskStage | null;
  /** The task has a stage that has not arrived yet. */
  stageLoading: boolean;
  /** The date column, already in words. */
  date: string;
  /** Spoken before `date`, where the heading alone would not make it clear. */
  datePrefix?: string;
  /** Shows the row's actions in place of its date. */
  active: boolean;
  /** The days that would change something, joined with commas; empty for a done task. */
  quickDays: string;
  hasNested: boolean;
  nestedOpen: boolean;
  animation?: string;
  /** On its way out or in, see `useSettling`. */
  state?: Entry<HomeTask>["state"];
  /** It was just added or moved here. */
  tinted: boolean;
  /** Show the subtle unassigned cue on multi-user installs. */
  multiUser: boolean;
  handlers: RowHandlers;
}

/** A task on Home: an agenda line, not a List row. It never repeats what its heading says. */
export const HomeTaskRow = memo(function HomeTaskRow({
  row,
  stage,
  stageLoading,
  date,
  datePrefix,
  active,
  quickDays,
  hasNested,
  nestedOpen,
  animation,
  state,
  tinted,
  multiUser,
  handlers,
}: HomeTaskRowProps) {
  const { task, depth } = row;
  const key = `task:${task.id}`;
  const isDone = task.status === "done";
  const days = quickDays ? (quickDays.split(",") as QuickDay[]) : [];
  const canMove = !isDone;
  const title = task.title ?? "Untitled task";
  const overdue = datePrefix === "Overdue: ";
  const lateDate = overdue && /^\d+ days?$/.test(date) ? `${date} late` : date;
  const keys = ariaKeysFor("home", multiUser);
  const showUnassigned = multiUser && !isDone && task.assigneeId === null;
  const hasMeta =
    task.priority !== "none" ||
    Boolean(date) ||
    Boolean(task.boardName) ||
    (depth === 0 && Boolean(task.parentTitle)) ||
    task.progress.total > 0 ||
    showUnassigned;
  const pickAfterMenuRef = useRef(false);

  return (
    <li
      inert={row.closing || state === "held" || state === "closing"}
      onPointerMove={(event) => handlers.onPointerMove(event, key)}
      className={cn(
        "tb-row relative h-[calc(var(--home-row)+1px)] scroll-my-10 overflow-hidden last:h-(--home-row)",
        state === "closing" && "tb-row-leaving",
        state === "opening" && "tb-row-arriving",
        active && "bg-surface-hover",
        // The whole row shows the focus, with a line at its left edge.
        "has-[[data-home-row]:focus-visible]:bg-surface-hover has-[[data-home-row]:focus-visible]:before:absolute has-[[data-home-row]:focus-visible]:before:inset-y-0 has-[[data-home-row]:focus-visible]:before:left-0 has-[[data-home-row]:focus-visible]:before:z-10 has-[[data-home-row]:focus-visible]:before:w-0.5 has-[[data-home-row]:focus-visible]:before:bg-accent",
        animation,
      )}
    >
      {tinted && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-0">
          <span className="tb-row-settled block h-full" />
        </span>
      )}
      <div
        className="relative flex h-(--home-row) items-center pr-2 @max-md/home:h-auto @max-md/home:min-h-[var(--home-row)] @max-md/home:items-start @max-md/home:py-[11px]"
        style={{ paddingLeft: PADDING + depth * INDENT }}
      >
        {depth > 0 && <NestingLines row={row} />}
        <span className="@max-md/home:flex @max-md/home:h-5 @max-md/home:shrink-0 @max-md/home:items-center @md/home:contents">
          {/* Always there, so the button stays the same one when the task is completed or its stage arrives. */}
          <Tooltip content={isDone ? null : stage?.name}>
            <CompleteButton
              task={task}
              stage={stage}
              stageLoading={stageLoading && !isDone}
              onToggle={() => handlers.toggleDone(task, !isDone)}
              // Takes 16px of the row (20px on touch), and is easier to hit than it looks.
              className="-mx-1 before:absolute before:-inset-1 before:content-[''] pointer-coarse:-mx-2.5"
            />
          </Tooltip>
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: the row holds a progress button, so it cannot be a button itself */}
        <div
          {...{ [ROW_ATTRIBUTE]: key }}
          data-task-id={task.id}
          role="button"
          tabIndex={0}
          aria-keyshortcuts={keys}
          onClick={() => handlers.open(task)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget || event.key !== "Enter") return;
            event.preventDefault();
            handlers.open(task);
          }}
          {...handlers.rowProps}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center pl-2 text-left text-sm outline-none @max-md/home:pointer-coarse:pl-3 @md/home:pl-4 pointer-coarse:text-[length:var(--tb-text-body)] @max-md/home:h-auto @max-md/home:flex-col @max-md/home:items-stretch @max-md/home:justify-center"
        >
          <span
            title={title}
            className={cn(
              "min-w-0 truncate font-medium transition-colors duration-[140ms]",
              // Beside a main task's name, that one is shortened first.
              "shrink",
              "@max-md/home:line-clamp-2 @max-md/home:whitespace-normal",
              isDone ? "text-ink-muted line-through" : "text-ink",
            )}
          >
            {title}
          </span>
          <span
            className={cn(
              "contents",
              "@max-md/home:mt-1 @max-md/home:flex @max-md/home:min-w-0 @max-md/home:items-center @max-md/home:gap-2.5 @max-md/home:whitespace-nowrap @max-md/home:text-xs @max-md/home:text-ink-muted @max-md/home:pointer-coarse:text-[length:var(--tb-text-secondary)]",
              !hasMeta && "@max-md/home:hidden!",
            )}
          >
            {depth === 0 && task.parentTitle && (
              <span
                title={`Subtask of ${task.parentTitle}`}
                className="ml-1 min-w-0 shrink-[9999] truncate text-ink-muted @max-md/home:order-3 @max-md/home:ml-0 @max-md/home:shrink"
              >
                in {task.parentTitle}
              </span>
            )}
            <SubtaskProgressButton
              progress={task.progress}
              expanded={hasNested && nestedOpen}
              identifier={task.identifier}
              onToggle={() => (hasNested ? handlers.toggleNested(task) : handlers.open(task))}
              className="ml-1.5 @max-md/home:order-5 @max-md/home:ml-0"
            />
            <span aria-hidden="true" className="min-w-0 flex-1 @max-md/home:hidden" />
            <span
              className={cn(
                // It and the id sit left of the title on wide rows; its column stays when empty so titles line up.
                "inline-flex w-4 shrink-0 justify-center @md/home:-order-1 @md/home:mr-4 @max-md/home:order-1",
                task.priority === "none" && "@max-md/home:hidden",
              )}
            >
              <PriorityIcon priority={task.priority} />
            </span>
            <Tooltip content={task.boardName}>
              <span className="hidden min-w-[var(--id-column,64px)] shrink-0 whitespace-nowrap text-xs text-ink-muted tabular-nums @md/home:-order-1 @md/home:mr-3 @md/home:inline pointer-coarse:text-[length:var(--tb-text-secondary)]">
                {task.identifier}
              </span>
            </Tooltip>
            {showUnassigned && (
              <span className="ml-1 inline-flex shrink-0 items-center @max-md/home:hidden">
                <UnassignedIcon size="xs" />
                <span className="sr-only">Unassigned</span>
              </span>
            )}
            <span
              className={cn(
                "ml-2 shrink-0 whitespace-nowrap text-right text-xs text-ink-secondary tabular-nums @md/home:w-20 pointer-coarse:text-[length:var(--tb-text-secondary)]",
                "@max-md/home:order-2 @max-md/home:ml-0 @max-md/home:text-left",
                overdue ? "@max-md/home:text-danger" : "@max-md/home:text-ink-muted",
                !date && "hidden @md/home:inline",
              )}
            >
              {date && datePrefix && <span className="sr-only @max-md/home:hidden">{datePrefix}</span>}
              <span className="@max-md/home:hidden">{date}</span>
              <span className="@md/home:hidden">{lateDate}</span>
            </span>
            {showUnassigned && (
              <span className="text-ink-muted @md/home:hidden @max-md/home:order-3">Unassigned</span>
            )}
            <span
              title={task.boardName}
              className="hidden @max-md/home:order-4 @max-md/home:block @max-md/home:min-w-0 @max-md/home:shrink-[9999] @max-md/home:truncate"
            >
              {task.boardName}
            </span>
          </span>
        </div>

        {canMove && active && (
          <span className="tb-row-actions absolute inset-y-0 right-0 flex items-center gap-1 bg-surface-hover pr-2 pl-2 before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-8 before:bg-linear-to-l before:from-surface-hover before:to-transparent @max-xl/home:hidden pointer-coarse:hidden">
            {days.map((day) => (
              <RowAction key={day} shortcut={QUICK_DAYS[day].key} onClick={() => handlers.moveTo(task, day)}>
                {QUICK_DAYS[day].label}
              </RowAction>
            ))}
            <RowAction shortcut={keyOf("date")} label="Pick a date" onClick={() => handlers.pickDate(task)}>
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
            </RowAction>
          </span>
        )}

        {canMove && (
          <span className="ml-1 -mr-1 hidden shrink-0 @max-xl/home:inline-flex @max-md/home:h-5 @max-md/home:items-center pointer-coarse:inline-flex">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label={`Move ${task.identifier} to another day`}
                  className="text-ink-muted pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
                >
                  <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                onCloseAutoFocus={(event) => {
                  if (!pickAfterMenuRef.current) return;
                  // Now that the menu is gone: its focus moving would close the date picker again.
                  pickAfterMenuRef.current = false;
                  event.preventDefault();
                  handlers.pickDate(task);
                }}
              >
                {days.map((day) => (
                  <DropdownMenuItem key={day} onSelect={() => handlers.moveTo(task, day)}>
                    {QUICK_DAYS[day].label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  onSelect={() => {
                    pickAfterMenuRef.current = true;
                  }}
                >
                  Pick a date…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        )}
      </div>
    </li>
  );
}, sameRow);

/** Rows are built anew on every render, so they are compared by what they hold. */
function sameRow(a: HomeTaskRowProps, b: HomeTaskRowProps): boolean {
  const { row: rowA, ...restA } = a;
  const { row: rowB, ...restB } = b;
  return (
    rowA.task === rowB.task &&
    rowA.depth === rowB.depth &&
    rowA.isLast === rowB.isLast &&
    rowA.closing === rowB.closing &&
    rowA.above.join() === rowB.above.join() &&
    (Object.keys(restA) as Array<keyof typeof restA>).every((key) => restA[key] === restB[key])
  );
}

function RowAction({
  shortcut,
  label,
  onClick,
  children,
}: {
  shortcut: string;
  label?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      // The keys do the same, so Tab goes from row to row.
      tabIndex={-1}
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] bg-surface-active px-2 text-xs font-medium text-ink transition-colors duration-100 hover:bg-border-strong"
    >
      {children}
      <Kbd variant="plain" className="text-ink-secondary!">
        {shortcut}
      </Kbd>
    </button>
  );
}

function NestingLines({ row }: { row: HomeRow<HomeTask> }) {
  const line = "pointer-events-none absolute bg-border";
  const left = lineLeft(row.depth - 1);
  return (
    <span aria-hidden="true">
      {row.above.map(
        (passes, level) =>
          passes && (
            // biome-ignore lint/suspicious/noArrayIndexKey: the level is what a line is
            <span key={level} className={cn(line, "inset-y-0 w-px")} style={{ left: lineLeft(level) }} />
          ),
      )}
      <span
        className={cn(line, "w-px", row.isLast ? "top-0 h-1/2 @max-md/home:h-[21px]" : "inset-y-0")}
        style={{ left }}
      />
      <span
        className={cn(line, "top-1/2 h-px @max-md/home:top-[21px]")}
        // Up to the ring, which starts 1px after the row's indent.
        style={{ left, width: INDENT - 6 }}
      />
    </span>
  );
}
