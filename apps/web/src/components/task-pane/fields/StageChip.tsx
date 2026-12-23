import type { BoardStage, Task } from "@taskboard/client";
import { Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FocusFirstItem,
  Skeleton,
} from "../../../ui";
import { StageIcon } from "../../StageIcon";
import { type ChipMenuProps, FIELD_INLINE_TRIGGER_CLS } from "./Chip";

export function StageItems({
  stages,
  current,
  onSelect,
}: {
  stages: BoardStage[];
  current: string | null;
  onSelect: (stageId: string) => void;
}) {
  return stages.map((stage, i) => (
    <DropdownMenuItem key={stage.id} onSelect={() => onSelect(stage.id)} className="justify-between">
      <span className="flex min-w-0 items-center gap-2">
        <StageIcon index={i} count={stages.length} color={stage.color} />
        <span className="truncate">{stage.name}</span>
      </span>
      {stage.id === current && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Current" />}
    </DropdownMenuItem>
  ));
}

export function StageChip({
  task,
  stages,
  stagesLoading = false,
  open,
  onOpenChange,
  onSelect,
}: ChipMenuProps & {
  task: Task;
  stages: BoardStage[];
  /** The task has a stage, but the board's stages have not arrived yet. */
  stagesLoading?: boolean;
  onSelect: (stageId: string) => void;
}) {
  const index = stages.findIndex((s) => s.id === task.stageId);
  const current = stages[index];

  if (stagesLoading) {
    return (
      <span role="status" aria-label="Loading stage" aria-busy="true" className={FIELD_INLINE_TRIGGER_CLS}>
        <Skeleton className="h-3.5 w-3.5 shrink-0 rounded-full" />
        <Skeleton className="h-3.5 w-14" />
      </span>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Stage: ${current?.name ?? "None"}`}
          className={FIELD_INLINE_TRIGGER_CLS}
        >
          <StageIcon
            index={current ? index : 0}
            count={current ? stages.length : 1}
            color={current?.color}
            empty={!current}
          />
          <span className="truncate">{current?.name ?? "No stage"}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-40">
        <FocusFirstItem />
        <StageItems stages={stages} current={task.stageId} onSelect={onSelect} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
