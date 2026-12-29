import type { Task } from "@taskboard/client";
import { useRef } from "react";
import { useSettings, useStages, useTask } from "../../api/hooks";
import { dayKey, safeTimezone, splitDue } from "../../lib/date";
import type { TaskActions } from "../../lib/useTaskActions";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  FocusFirstItem,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "../../ui";
import { AssigneePicker } from "../AssigneePicker";
import { DayPicker } from "../DayPicker";
import { LabelPicker } from "../task-pane/fields/LabelPicker";
import { PRIORITIES, PriorityItems } from "../task-pane/fields/PriorityChip";
import { StageItems } from "../task-pane/fields/StageChip";

export type TaskMenuKind = "stage" | "priority" | "labels" | "date" | "assignee";
export type OpenTaskMenu = {
  kind: TaskMenuKind;
  task: Omit<Task, "notes">;
  /** Where the row was when the menu opened: it may leave while the menu is still closing. */
  rect: DOMRect;
};

/** Below a card, or at the right end of a wide row, where its date and actions are. */
const WIDE = 480;

/** The menu a key opened, at the task it was pressed on. */
export function TaskMenu({
  menu,
  actions,
  onClose,
  onClosed,
}: {
  menu: OpenTaskMenu | null;
  actions: TaskActions;
  onClose: () => void;
  /** Called when it is gone, to put the focus back. */
  onClosed: () => void;
}) {
  // What it shows while it closes.
  const lastRef = useRef(menu);
  if (menu) lastRef.current = menu;
  const last = lastRef.current;
  const anchorRef = useRef({ getBoundingClientRect: () => lastRef.current?.rect ?? new DOMRect() });
  if (!last) return null;

  const { kind, task, rect } = last;
  const align = rect.width > WIDE ? "end" : "start";
  const open = menu !== null;
  const onOpenChange = (next: boolean) => {
    if (!next) onClose();
  };
  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    onClosed();
  };

  if (kind === "stage" || kind === "priority") {
    return (
      <DropdownMenu key={kind} open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden="true"
            className="pointer-events-none fixed"
            style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align={align}
          aria-label={`${kind === "stage" ? "Stage" : "Priority"} of ${task.identifier}`}
          className="w-40"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <FocusFirstItem />
          {kind === "stage" ? (
            <TaskStages task={task} onSelect={actions.setStage} />
          ) : (
            <PriorityItems
              current={task.priority}
              onSelect={(priority) =>
                actions.setPriority(
                  task,
                  priority,
                  PRIORITIES.find(({ value }) => value === priority)?.label ?? priority,
                )
              }
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <Popover key={kind} open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        align={align}
        sideOffset={2}
        aria-label={`${kind === "date" ? "Date" : kind === "assignee" ? "Assignee" : "Labels"} of ${task.identifier}`}
        className={kind === "date" ? "p-2" : kind === "assignee" ? "w-60 p-2" : "w-54 p-2"}
        // Both put the focus in the right place themselves.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {kind === "date" ? (
          <TaskDay
            key={task.id}
            task={task}
            onPick={(day) => {
              onClose();
              if (day) actions.moveToDay(task, day);
              else actions.clearDay(task);
            }}
          />
        ) : kind === "assignee" ? (
          <TaskAssignee task={task} actions={actions} onPicked={onClose} />
        ) : (
          <TaskLabels task={task} />
        )}
      </PopoverContent>
    </Popover>
  );
}

type MenuTask = OpenTaskMenu["task"];

function TaskStages({ task, onSelect }: { task: MenuTask; onSelect: TaskActions["setStage"] }) {
  const { data: stages = [] } = useStages(task.boardId);
  return (
    <StageItems
      stages={stages}
      current={task.stageId}
      onSelect={(id) => onSelect(task, id, stages.find((stage) => stage.id === id)?.name ?? "another stage")}
    />
  );
}

function TaskDay({ task, onPick }: { task: MenuTask; onPick: (day: string | null) => void }) {
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  return (
    <>
      <DayPicker
        label="Due date"
        value={splitDue(task.dueAt, tz)?.date ?? null}
        today={dayKey(new Date(), tz)}
        onPick={onPick}
      />
      {task.dueAt && (
        <Button size="sm" variant="ghost" className="mt-1 w-full" onClick={() => onPick(null)}>
          No date
        </Button>
      )}
    </>
  );
}

/** Stays open while several labels are ticked, so it reads the task as it is now. */
function TaskLabels({ task }: { task: MenuTask }) {
  const { data = task } = useTask(task.id);
  return <LabelPicker task={data} />;
}

function TaskAssignee({
  task,
  actions,
  onPicked,
}: {
  task: MenuTask;
  actions: TaskActions;
  onPicked: () => void;
}) {
  const { data = task } = useTask(task.id);
  return (
    <AssigneePicker
      value={data.assigneeId}
      current={data.assignee}
      onPick={(user) => {
        actions.setAssignee(data, user?.id ?? null, user);
        onPicked();
      }}
    />
  );
}
