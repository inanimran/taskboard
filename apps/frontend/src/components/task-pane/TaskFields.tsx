import type { PropertyType, Task } from "@taskboard/client";
import { Bell, Calendar, Flag, Link2, Paperclip, Repeat, Tag } from "lucide-react";
import { type ReactNode, type Ref, useImperativeHandle, useRef, useState } from "react";
import { useBoardProperties, useMultiUser, useSettings, useStages } from "../../api/hooks";
import { PROPERTY_TYPE_META } from "../../api/hooks/properties";
import { timeFormatOf } from "../../lib/date";
import { keyOf } from "../../lib/taskKeys";
import { useTaskActions } from "../../lib/useTaskActions";
import type { TaskMenuKind } from "../task-keys/TaskMenu";
import { useTaskDrafts } from "./drafts";
import { type AddableField, AddChip } from "./fields/AddChip";
import { AssigneeChip } from "./fields/AssigneeChip";
import { ChipSlot, PropertyRow } from "./fields/Chip";
import { DependsOnLine, RequiredByLine } from "./fields/DependencyLines";
import { DueChip } from "./fields/DueChip";
import { LabelChips } from "./fields/LabelChips";
import { PRIORITIES, PriorityChip } from "./fields/PriorityChip";
import { hasPropertyValue, PropertyChip } from "./fields/PropertyChip";
import { ReminderChip } from "./fields/ReminderChip";
import { RepeatChip } from "./fields/RepeatChip";
import { StageChip } from "./fields/StageChip";
import { usePaneFiles } from "./files/paneFiles";
import { useTaskGone } from "./taskGone";

export type TaskFieldsHandle = { open: (kind: TaskMenuKind) => void };
const FIELD_OF: Record<TaskMenuKind, string> = {
  date: "due",
  stage: "stage",
  priority: "priority",
  labels: "labels",
  assignee: "assignee",
};

/** The task's properties as a calm two-column list. Empty ones wait in the last row, "+ Add". */
export function TaskFields({ task, ref }: { task: Task; ref?: Ref<TaskFieldsHandle> }) {
  const stagesQuery = useStages(task.boardId);
  const stages = stagesQuery.data ?? [];
  const stagesLoading = Boolean(task.stageId) && stagesQuery.data === undefined;
  const { data: properties = [] } = useBoardProperties(task.boardId);
  const { data: settings } = useSettings();
  const multiUser = useMultiUser();
  const tz = settings?.personal.timezone ?? "UTC";
  const sharedTz = settings?.shared.timezone ?? tz;
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const drafts = useTaskDrafts(task.id);
  const gone = useTaskGone();
  const { canAttach, pick } = usePaneFiles();

  const actions = useTaskActions();
  const addRef = useRef<HTMLButtonElement | null>(null);

  /** The fields whose menu or editor is open. */
  const [openFields, setOpenFields] = useState<ReadonlySet<string>>(() => new Set());
  const setOpen = (key: string, open: boolean) =>
    setOpenFields((current) => {
      if (current.has(key) === open) return current;
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  const menu = (key: string) => ({
    open: openFields.has(key) && !gone,
    onOpenChange: (open: boolean) => setOpen(key, open),
  });

  useImperativeHandle(ref, () => ({ open: (kind) => setOpen(FIELD_OF[kind], true) }));

  const dependsOnCount = task.dependsOn.length;
  const has: Record<string, boolean> = {
    priority: task.priority !== "none",
    due: task.dueAt !== null,
    reminder: task.dueAt !== null && task.remindOffset !== null,
    repeat: task.dueAt !== null && Boolean(task.recurrence),
    labels: task.labels.length > 0,
    dependsOn: dependsOnCount > 0,
  };
  for (const property of properties) {
    has[property.id] =
      hasPropertyValue(task.properties?.[property.id]) ||
      drafts.some((draft) => draft.field === `property:${property.id}`);
  }

  const addable: AddableField[] = [
    { key: "priority", label: "Priority", icon: Flag, shortcut: keyOf("priority") },
    { key: "due", label: "Due date", icon: Calendar, shortcut: keyOf("date") },
    // Both count from the due date.
    ...(task.dueAt
      ? [
          { key: "reminder", label: "Reminder", icon: Bell },
          { key: "repeat", label: "Repeat", icon: Repeat },
        ]
      : []),
    { key: "labels", label: "Labels", icon: Tag, shortcut: keyOf("labels") },
    { key: "dependsOn", label: "Depends on", icon: Link2 },
    ...(canAttach ? [{ key: "files", label: "Attach file", icon: Paperclip, tick: () => pick("task") }] : []),
    ...properties.map((property) => ({
      key: property.id,
      label: property.name,
      icon: (PROPERTY_TYPE_META[property.type as PropertyType] ?? PROPERTY_TYPE_META.text).icon,
      // There is nothing to choose for a checkbox: adding it ticks it.
      ...(property.type === "checkbox" ? { tick: () => void actions.setProperty(task, property, true) } : {}),
    })),
  ]
    .filter(({ key }) => !has[key])
    .map((field) => ({
      ...field,
      onSelect: () => {
        if ("tick" in field && field.tick) field.tick();
        else setOpen(field.key, true);
      },
    }));

  const slot = (key: string) => ({
    shown: Boolean(has[key]) || openFields.has(key),
    fallbackFocusRef: addRef,
  });

  const hasStage = !task.parentTaskId;
  const showPriority = Boolean(has.priority) || openFields.has("priority");
  const showStatusRow = hasStage || showPriority;
  const statusLabel = hasStage ? "Stage" : "Priority";

  return (
    // biome-ignore lint/a11y/useSemanticElements: not a form
    <div role="group" aria-label="Properties">
      <WhileThere>
        <ChipSlot shown={showStatusRow} fallbackFocusRef={addRef}>
          <PropertyRow label={statusLabel}>
            <div className="-ml-[7px] flex flex-wrap items-center gap-x-1">
              {hasStage && (
                <StageChip
                  task={task}
                  stages={stages}
                  stagesLoading={stagesLoading}
                  {...menu("stage")}
                  onSelect={(stageId) =>
                    actions.setStage(
                      task,
                      stageId,
                      stages.find((stage) => stage.id === stageId)?.name ?? "another stage",
                    )
                  }
                />
              )}
              <ChipSlot {...slot("priority")}>
                <PriorityChip
                  task={task}
                  {...menu("priority")}
                  onSelect={(priority) =>
                    actions.setPriority(
                      task,
                      priority,
                      PRIORITIES.find(({ value }) => value === priority)?.label ?? priority,
                    )
                  }
                />
              </ChipSlot>
            </div>
          </PropertyRow>
        </ChipSlot>

        {multiUser && (
          <PropertyRow label="Assignee">
            <div className="-ml-[7px] flex flex-wrap items-center gap-x-1">
              <AssigneeChip task={task} {...menu("assignee")} />
            </div>
          </PropertyRow>
        )}

        <ChipSlot {...slot("due")}>
          <PropertyRow label="Due">
            <div className="-ml-[7px] flex flex-wrap items-center gap-x-1">
              <DueChip
                task={task}
                tz={tz}
                timeFormat={timeFormat}
                {...menu("due")}
                onSave={(dueAt, edit) =>
                  dueAt === null ? actions.clearDay(task, edit) : actions.setDue(task, dueAt, edit)
                }
              />
              <ChipSlot {...slot("reminder")}>
                <ReminderChip
                  task={task}
                  tz={tz}
                  sharedTz={sharedTz}
                  timeFormat={timeFormat}
                  {...menu("reminder")}
                  onSelect={(remindOffset) => actions.setReminder(task, remindOffset)}
                />
              </ChipSlot>
              <ChipSlot {...slot("repeat")}>
                <RepeatChip
                  task={task}
                  tz={tz}
                  sharedTz={sharedTz}
                  timeFormat={timeFormat}
                  {...menu("repeat")}
                  onSelect={(recurrence) => actions.setRepeat(task, recurrence)}
                />
              </ChipSlot>
            </div>
          </PropertyRow>
        </ChipSlot>

        <ChipSlot {...slot("labels")}>
          <LabelChips task={task} {...menu("labels")} />
        </ChipSlot>
      </WhileThere>

      {properties.map((property) => (
        <ChipSlot key={property.id} {...slot(property.id)}>
          <PropertyChip
            task={task}
            property={property}
            tz={tz}
            timeFormat={timeFormat}
            {...menu(property.id)}
          />
        </ChipSlot>
      ))}

      <ChipSlot {...slot("dependsOn")}>
        <DependsOnLine task={task} {...menu("dependsOn")} />
      </ChipSlot>
      {task.requiredBy.length > 0 && <RequiredByLine task={task} />}

      <WhileThere>
        <AddChip
          boardId={task.boardId}
          fields={addable}
          propertyCount={properties.length}
          canAttach={canAttach}
          buttonRef={addRef}
        />
      </WhileThere>
    </div>
  );
}

/** Disables the controls in it once the task was deleted. Text fields stay outside: they can still be typed in. */
function WhileThere({ children }: { children: ReactNode }) {
  return (
    <fieldset disabled={useTaskGone()} className="min-w-0">
      {children}
    </fieldset>
  );
}
