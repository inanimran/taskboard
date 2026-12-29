import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useDeleteStage } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { apiOf } from "../../api/scope";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Select,
  useToast,
} from "../../ui";
import { useUndoToast } from "./undo";

export type StageRef = { id: string; name: string; count: number };

export function DeleteStageDialog({
  boardId,
  stage,
  stages,
  onOpenChange,
}: {
  boardId: string;
  /** The stage to delete; null closes the dialog. */
  stage: StageRef | null;
  /** Every live stage of the board, in order. */
  stages: Array<{ id: string; name: string }>;
  onOpenChange: (open: boolean) => void;
}) {
  const others = stages.filter((s) => s.id !== stage?.id);
  // The parent keys this dialog by stage id, so the default target resets per stage.
  const [moveTo, setMoveTo] = useState<string>(() => others[0]?.id ?? "");
  const deleteStage = useDeleteStage(boardId);
  const { toast } = useToast();
  const qc = useQueryClient();
  const undoToast = useUndoToast();

  if (!stage) return null;
  const lastStage = others.length === 0;

  const confirm = () => {
    deleteStage.mutate(
      { id: stage.id, moveTo: moveTo || null },
      {
        onSuccess: (result) => {
          onOpenChange(false);
          const target = stages.find((s) => s.id === result.movedTasksTo)?.name;
          undoToast({
            title: `Deleted ${stage.name}`,
            description:
              result.movedTasks > 0
                ? `${result.movedTasks} ${result.movedTasks === 1 ? "task" : "tasks"} moved to ${target ?? "another stage"}`
                : undefined,
            undoMessage: `${stage.name} is back`,
            undo: () => apiOf(qc).tasks.undoBatch(result.batchId),
          });
        },
        onError: (error) =>
          toast({
            title: "Could not delete the stage",
            description: errorMessage(error),
            variant: "danger",
            group: {
              key: "failed:stage",
              title: (count) => `Could not update ${count} stages`,
            },
          }),
      },
    );
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete “{stage.name}”?</DialogTitle>
          <DialogDescription>
            {lastStage
              ? "A board needs at least one stage. Add another stage first."
              : stage.count > 0
                ? `Its ${stage.count} ${stage.count === 1 ? "task moves" : "tasks move"} to the stage you choose.`
                : "The stage is empty."}
          </DialogDescription>
        </DialogHeader>
        {!lastStage && stage.count > 0 && (
          <div className="flex flex-col gap-1.5 text-xs text-ink-secondary">
            <span>Move tasks to</span>
            <Select
              value={moveTo}
              onValueChange={setMoveTo}
              options={others.map((s) => ({ value: s.id, label: s.name }))}
              aria-label="Move tasks to"
            />
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={lastStage}
            loading={deleteStage.isPending}
            onClick={confirm}
          >
            Delete stage
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
