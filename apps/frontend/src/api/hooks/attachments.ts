import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Task, TaskAttachment } from "@taskboard/client";
import { useToast } from "../../ui";
import { errorMessage, isApiError } from "../client";
import { queryKeys } from "../keys";
import { apiOf } from "../scope";
import { patchTask } from "./taskCaches";

/** Takes an attachment off its task at once, with Undo. Links to the file in texts keep working. */
export function useRemoveAttachment() {
  const qc = useQueryClient();
  const { toast, dismiss } = useToast();
  const remove = useMutation({ mutationFn: (id: string) => apiOf(qc).files.removeAttachment(id) });
  const restore = useMutation({ mutationFn: (id: string) => apiOf(qc).files.restoreAttachment(id) });

  const change = (taskId: string, next: (list: TaskAttachment[]) => TaskAttachment[]) =>
    patchTask(qc, taskId, (task) => {
      const { attachments } = task as Task;
      return attachments ? { ...task, attachments: next(attachments) } : task;
    });
  const refresh = (taskId: string) => {
    void qc.invalidateQueries({
      predicate: ({ queryKey, state }) =>
        queryKey[0] === "task" && queryKey.length === 2 && (state.data as Task | undefined)?.id === taskId,
    });
    void qc.invalidateQueries({ queryKey: queryKeys.activity() });
    void qc.invalidateQueries({ queryKey: queryKeys.trash() });
  };
  const putBack = (attachment: TaskAttachment) =>
    change(attachment.taskId, (list) =>
      list.some(({ id }) => id === attachment.id)
        ? list
        : [...list, attachment].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    );

  return async (attachment: TaskAttachment): Promise<void> => {
    const { id, taskId, file } = attachment;
    // A refetch that began before would bring it back for a moment.
    await qc.cancelQueries({ queryKey: ["task"], predicate: ({ queryKey }) => queryKey.length === 2 });
    change(taskId, (list) => list.filter((item) => item.id !== id));
    const removing = remove.mutateAsync(id);
    const toastId = toast({
      title: `Removed ${file.name}`,
      undoMessage: `Restored ${file.name}`,
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            await removing;
          } catch {
            return false;
          }
          try {
            await restore.mutateAsync(id);
            putBack(attachment);
            return true;
          } catch (error) {
            if (isApiError(error) && error.status === 404) return false;
            if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
            toast({
              title: `Could not restore ${file.name}`,
              description: errorMessage(error, "Please try again."),
              variant: "danger",
            });
            return false;
          } finally {
            refresh(taskId);
          }
        },
      },
    });
    try {
      await removing;
    } catch (error) {
      // Somebody else removed it first, which is just as well.
      if (!isApiError(error) || error.status !== 404) {
        putBack(attachment);
        dismiss(toastId);
        toast({
          title: `Could not remove ${file.name}`,
          description: errorMessage(error, "Please try again."),
          variant: "danger",
          group: { key: "failed:attachment-remove", title: (count) => `Could not remove ${count} files` },
        });
      }
    } finally {
      refresh(taskId);
    }
  };
}
