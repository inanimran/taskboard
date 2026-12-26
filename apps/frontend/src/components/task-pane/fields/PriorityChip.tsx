import type { Task } from "@taskboard/client";
import { Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FocusFirstItem,
} from "../../../ui";
import { PriorityIcon } from "../../board/TaskMeta";
import { type ChipMenuProps, FIELD_INLINE_TRIGGER_CLS } from "./Chip";

export const PRIORITIES: Array<{ value: Task["priority"]; label: string }> = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
];

export function PriorityItems({
  current,
  onSelect,
}: {
  current: Task["priority"];
  onSelect: (priority: Task["priority"]) => void;
}) {
  return PRIORITIES.map((opt) => (
    <DropdownMenuItem key={opt.value} onSelect={() => onSelect(opt.value)} className="justify-between">
      <span className="flex items-center gap-2">
        <span aria-hidden="true" className="flex h-3.5 w-3.5">
          <PriorityIcon priority={opt.value} />
        </span>
        <span>{opt.label}</span>
      </span>
      {current === opt.value && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Current" />}
    </DropdownMenuItem>
  ));
}

export function PriorityChip({
  task,
  open,
  onOpenChange,
  onSelect,
}: ChipMenuProps & { task: Task; onSelect: (priority: Task["priority"]) => void }) {
  const label = PRIORITIES.find((p) => p.value === task.priority)?.label ?? "None";
  const isSet = task.priority !== "none";

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Priority: ${label}`} className={FIELD_INLINE_TRIGGER_CLS}>
          <PriorityIcon priority={task.priority} />
          {isSet ? <span>{label}</span> : <span className="text-ink-muted">Priority</span>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-34">
        <FocusFirstItem />
        <PriorityItems current={task.priority} onSelect={onSelect} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
