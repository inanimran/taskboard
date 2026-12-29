import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicUser, UserListItem } from "@taskboard/client";
import { useEffect, useState } from "react";
import { invalidateBoardViews } from "../../../api/board-hooks";
import { errorMessage } from "../../../api/client";
import { useBoards, useUsers } from "../../../api/hooks";
import { queryKeys } from "../../../api/keys";
import { openTasksQuery } from "../../../api/queries";
import { apiOf } from "../../../api/scope";
import {
  fetchAllOpenTasks,
  ReassignRollbackError,
  reassignTasksInBulk,
  undoReassignBatches,
} from "../../../lib/reassignTasks";
import { useOpenTask } from "../../../lib/useOpenTask";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  useToast,
} from "../../../ui";
import { AssigneePicker } from "../../AssigneePicker";
import { useUndoToast } from "../../board/undo";
import { FormAlert } from "../../FormAlert";

/** Open tasks of somebody who is turned off or left the workspace, with one action to reassign all of them, and Undo. */
export function OpenTasksDialog({
  user,
  onClose,
}: {
  user: Pick<PublicUser, "id" | "username"> | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: boards = [] } = useBoards();
  const { openTask } = useOpenTask();
  const undoToast = useUndoToast();
  const { toast } = useToast();
  const { data: people } = useUsers();
  // Tasks do not go back to somebody who left, so there is no Undo to offer.
  const hasLeft = people?.some((person) => person.id === user?.id && "former" in person) ?? false;
  const [busy, setBusy] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tasksQuery = useQuery({
    ...openTasksQuery(user?.id ?? ""),
    enabled: Boolean(user),
  });
  const tasks = tasksQuery.data?.tasks ?? [];

  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    setError(null);
    setBusy(false);
    setAssignOpen(false);
  }, [userId]);

  const reassign = async (target: { id: string; username: string } | null) => {
    if (!user || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Fetch again right before sending, so a task someone else just moved is not overwritten.
      const current = await fetchAllOpenTasks(user.id, (query) => apiOf(qc).tasks.list(query));
      qc.setQueryData(queryKeys.openTasksOf(user.id), current);
      if (current.tasks.length === 0) {
        invalidateBoardViews(qc);
        void qc.invalidateQueries({ queryKey: queryKeys.users });
        setError(`No open tasks to reassign from ${user.username} anymore.`);
        return;
      }
      const result = await reassignTasksInBulk(
        current.tasks.map((task) => task.id),
        target?.id ?? null,
        (input) => apiOf(qc).tasks.bulk(input),
        (batchId) => apiOf(qc).tasks.undoBatch(batchId),
      );
      invalidateBoardViews(qc);
      qc.setQueryData<UserListItem[]>(queryKeys.users, (users) =>
        users?.map((person) => {
          if (!("openTasks" in person) || person.openTasks === undefined) return person;
          if (person.id === user.id)
            return { ...person, openTasks: Math.max(0, person.openTasks - result.tasks) };
          if (target && person.id === target.id)
            return { ...person, openTasks: person.openTasks + result.tasks };
          return person;
        }),
      );
      void qc.invalidateQueries({ queryKey: queryKeys.users });
      const count = result.tasks;
      const unit = count === 1 ? "task" : "tasks";
      const title = target
        ? `Reassigned ${count} ${unit} to ${target.username}`
        : `Unassigned ${count} ${unit}`;
      if (hasLeft) {
        toast({ title });
        onClose();
        return;
      }
      undoToast({
        title,
        undoMessage: `Put ${count} ${unit} back with ${user.username}`,
        partialDescription: (partial) => {
          const back = partial.restored ?? 0;
          const kept = partial.skipped?.length ?? 0;
          const backText =
            back === 0
              ? "No tasks went back"
              : `${back} ${back === 1 ? "task" : "tasks"} went back with ${user.username}`;
          const keptText = `${kept} ${kept === 1 ? "task was" : "tasks were"} changed again since and ${kept === 1 ? "was" : "were"} kept`;
          return `${backText}; ${keptText}.`;
        },
        undo: async () => {
          try {
            return await undoReassignBatches(result.batchIds, (batchId) =>
              apiOf(qc).tasks.undoBatch(batchId),
            );
          } finally {
            void qc.invalidateQueries({ queryKey: queryKeys.users });
          }
        },
        onUndone: () => {
          void qc.invalidateQueries({ queryKey: queryKeys.users });
          void qc.invalidateQueries({ queryKey: queryKeys.openTasksOf(user.id) });
        },
      });
      onClose();
    } catch (err) {
      if (err instanceof ReassignRollbackError) {
        invalidateBoardViews(qc);
        void qc.invalidateQueries({ queryKey: queryKeys.users });
        void qc.invalidateQueries({ queryKey: queryKeys.openTasksOf(user.id) });
        const unit = err.movedTasks === 1 ? "task was" : "tasks were";
        setError(
          `Could not reassign all the tasks: ${err.movedTasks} ${unit} already moved and could not be put back. The list and count have been refreshed.`,
        );
      } else {
        setError(errorMessage(err, "Could not reassign the tasks."));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      {user && (
        <DialogContent className="max-w-md!">
          <DialogHeader>
            <DialogTitle className="break-words">{user.username}’s open tasks</DialogTitle>
            <DialogDescription>
              {tasksQuery.isLoading
                ? `Loading ${user.username}’s open tasks…`
                : `${tasks.length} open ${tasks.length === 1 ? "task" : "tasks"} still assigned to ${user.username}.`}{" "}
              Reassign them to someone else or leave them unassigned.
              {hasLeft && ` This can’t be undone, because ${user.username} is no longer in this workspace.`}
            </DialogDescription>
          </DialogHeader>
          {error && <FormAlert>{error}</FormAlert>}
          {tasksQuery.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3">
              <p className="text-sm text-ink-secondary">Could not load their open tasks.</p>
              <Button
                size="sm"
                variant="secondary"
                loading={tasksQuery.isFetching}
                onClick={() => void tasksQuery.refetch()}
              >
                Try again
              </Button>
            </div>
          ) : tasksQuery.isLoading ? (
            <div className="flex items-center gap-2 px-1 py-4 text-sm text-ink-secondary">
              <Spinner size="sm" />
              <span>Loading…</span>
            </div>
          ) : tasks.length === 0 ? (
            <p className="px-1 py-4 text-sm text-ink-secondary">No open tasks.</p>
          ) : (
            <ul className="tb-menu-scroll -mx-1 max-h-64 space-y-0.5 overflow-y-auto p-1">
              {tasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      openTask(task.identifier);
                    }}
                    className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left outline-none hover:bg-surface-hover focus-visible:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3"
                  >
                    <span className="shrink-0 text-xs tabular-nums text-ink-muted">{task.identifier}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">
                      {task.title ?? "Untitled task"}
                    </span>
                    <span className="max-w-28 shrink-0 truncate text-xs text-ink-muted">
                      {boards.find((board) => board.id === task.boardId)?.name ?? ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              Close
            </Button>
            <Popover open={assignOpen} onOpenChange={setAssignOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="primary"
                  disabled={tasksQuery.isLoading || tasks.length === 0 || busy}
                  loading={busy}
                >
                  Reassign all to…
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" side="top" className="w-60 p-2">
                <AssigneePicker
                  onPick={(picked) => {
                    setAssignOpen(false);
                    void reassign(picked);
                  }}
                />
              </PopoverContent>
            </Popover>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
