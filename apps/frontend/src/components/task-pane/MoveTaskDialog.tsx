import type { BoardListResult, Task } from "@taskboard/client";
import type { FormEvent } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Select,
} from "../../ui";

export interface MoveTaskDialogProps {
  task: Task;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  otherBoards: BoardListResult;
  targetBoardId: string;
  onTargetBoardChange: (boardId: string) => void;
  isPending: boolean;
  onSubmit: (e: FormEvent) => void;
}

export function MoveTaskDialog({
  task,
  open,
  onOpenChange,
  otherBoards,
  targetBoardId,
  onTargetBoardChange,
  isPending,
  onSubmit,
}: MoveTaskDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Move to board</DialogTitle>
          <DialogDescription>
            Move {task.identifier} to another board. Existing board labels will be cleared.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3">
          <div>
            <label htmlFor="move-target-board" className="mb-1 block text-xs font-medium text-ink">
              Destination board
            </label>
            <Select
              id="move-target-board"
              value={targetBoardId}
              onValueChange={onTargetBoardChange}
              options={otherBoards.map((b) => ({ value: b.id, label: `${b.name} (${b.key})` }))}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!targetBoardId} loading={isPending}>
              Move task
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
