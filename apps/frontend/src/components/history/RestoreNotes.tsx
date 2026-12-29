import { useQueryClient } from "@tanstack/react-query";
import { StaleWriteError } from "@taskboard/client";
import { useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import { useBoard, useTask, useUpdateTask } from "../../api/hooks";
import { queryKeys } from "../../api/keys";
import { apiOf } from "../../api/scope";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "../../ui";
import { notesRestoreAction } from "../task-pane/history";

/** Puts the older description back after an edit, as a normal edit with Undo. */
export function RestoreNotes({
  taskId,
  taskDeleted,
  from,
  to,
}: {
  taskId: string;
  taskDeleted: boolean;
  from: unknown;
  to: unknown;
}) {
  const qc = useQueryClient();
  const update = useUpdateTask();
  const { toast, dismiss } = useToast();
  const taskResult = useTask(taskDeleted ? null : taskId);
  const task = taskResult.isPlaceholderData ? undefined : taskResult.data;
  const board = useBoard(task?.boardId ?? "");
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<string | null>(null);

  const archived = Boolean(board.data?.archivedAt);
  const action = task && board.data ? notesRestoreAction(from, to, task.notes) : "hidden";
  if (taskDeleted || archived || action === "hidden") return null;

  const oldText = typeof from === "string" ? from : "";
  const failed = (title: string, error: unknown) =>
    toast({ title, description: errorMessage(error), variant: "danger" });

  const write = async (target: string, expected: string) => {
    setBusy(true);
    const writing = update.mutateAsync({
      idOrKey: taskId,
      patch: { notes: target, expected: { notes: expected } },
    });
    const toastId = toast({
      title: "Description restored",
      undoMessage: "Newer description put back",
      action: {
        label: "Undo",
        onClick: async () => {
          let restored: string;
          try {
            const saved = await writing;
            restored = saved.notes ?? "";
          } catch {
            return false;
          }
          try {
            await update.mutateAsync({
              idOrKey: taskId,
              patch: { notes: expected, expected: { notes: restored } },
            });
            return true;
          } catch (error) {
            if (error instanceof StaleWriteError) {
              toast({
                title: "Could not undo",
                description: "The description changed just now. It was left as it is.",
                variant: "danger",
              });
              return false;
            }
            if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
            failed("Could not undo", error);
            return false;
          }
        },
      },
    });
    try {
      await writing;
    } catch (error) {
      dismiss(toastId);
      if (error instanceof StaleWriteError) {
        toast({ title: "The description changed just now. Try again.", variant: "danger" });
      } else {
        failed("Could not restore the description", error);
      }
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    try {
      const fresh = await apiOf(qc).tasks.get(taskId);
      const now = notesRestoreAction(from, to, fresh.notes);
      if (now === "hidden") {
        qc.setQueryData(queryKeys.task(fresh.id), fresh);
        qc.setQueryData(queryKeys.task(fresh.identifier), fresh);
        return;
      }
      if (now === "ask") {
        setAsk(fresh.notes ?? "");
        return;
      }
      await write(oldText, fresh.notes ?? "");
    } catch (error) {
      failed("Could not restore the description", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        title="Put back the description as it was before this change"
        loading={busy && ask === null}
        onClick={() => void start()}
        className="-ml-2"
      >
        Restore this version
      </Button>
      <Dialog
        open={ask !== null}
        onOpenChange={(open) => {
          if (!open) setAsk(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore the older description?</DialogTitle>
            <DialogDescription>
              It was edited again after this change. Those later edits will be replaced; you can undo this.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setAsk(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              onClick={() => {
                const expected = ask;
                setAsk(null);
                if (expected !== null) void write(oldText, expected);
              }}
            >
              Restore
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
