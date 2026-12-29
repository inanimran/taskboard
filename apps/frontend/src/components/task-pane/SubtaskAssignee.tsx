import type { Task } from "@taskboard/client";
import { useState } from "react";
import { offSuffix } from "../../lib/assigning";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui";
import { AssigneePicker } from "../AssigneePicker";
import { Avatar } from "../Avatar";

/** A subtask's assignee avatar: a picker on desktop, the subtask itself on touch. */
export function SubtaskAssignee({
  sub,
  coarse,
  onOpenTask,
  onPick,
}: {
  sub: Task;
  coarse: boolean;
  onOpenTask: () => void;
  onPick: (user: { id: string; username: string } | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const assignee = sub.assignee;
  if (!assignee) return null;
  const button = (
    <button
      type="button"
      aria-label={`Assignee: ${assignee.username}${offSuffix(assignee)}`}
      title={`Assigned to ${assignee.username}${offSuffix(assignee)}`}
      onClick={(event) => {
        event.stopPropagation();
        if (coarse) onOpenTask();
      }}
      className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
    >
      <Avatar user={assignee} size="sm" />
    </button>
  );
  if (coarse) return button;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-2">
        <AssigneePicker
          value={sub.assigneeId}
          current={assignee}
          onPick={(user) => {
            onPick(user);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
