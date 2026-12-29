import type { Task } from "@taskboard/client";
import { useRef } from "react";
import { offLabel, offSuffix } from "../../../lib/assigning";
import { useTaskActions } from "../../../lib/useTaskActions";
import { Badge, Popover, PopoverContent, PopoverTrigger } from "../../../ui";
import { AssigneePicker } from "../../AssigneePicker";
import { Avatar, UnassignedIcon } from "../../Avatar";
import { type ChipMenuProps, FIELD_INLINE_TRIGGER_CLS } from "./Chip";

/** The task pane's Assignee value: a person's avatar and name, or a dashed Unassigned outline. */
export function AssigneeChip({ task, open, onOpenChange }: ChipMenuProps & { task: Task }) {
  const actions = useTaskActions();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const assignee = task.assignee;
  const label = assignee ? `Assignee: ${assignee.username}${offSuffix(assignee)}` : "Assignee: Unassigned";

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button ref={triggerRef} type="button" aria-label={label} className={FIELD_INLINE_TRIGGER_CLS}>
          {assignee ? (
            <>
              <Avatar user={assignee} size="md" />
              <span className="min-w-0 truncate" title={assignee.username}>
                {assignee.username}
              </span>
              {assignee.disabled && (
                <Badge variant="neutral" className="shrink-0">
                  {offLabel(assignee)}
                </Badge>
              )}
            </>
          ) : (
            <>
              <UnassignedIcon size="md" />
              <span className="truncate text-ink-muted">Unassigned</span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-60 p-2"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) triggerRef.current?.focus({ preventScroll: true });
        }}
      >
        <AssigneePicker
          value={task.assigneeId}
          current={task.assignee}
          onPick={(user) => {
            actions.setAssignee(task, user?.id ?? null, user);
            onOpenChange(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
