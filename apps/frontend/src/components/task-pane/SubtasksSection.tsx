import type { Task } from "@taskboard/client";
import { ArrowDown, ArrowUp, GripVertical, Plus } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useCreateTask, useMultiUser, useReorderTasks, useSettings, useTaskSubtasks } from "../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { cn } from "../../lib/cn";
import { dueState, formatDue, timeFormatOf } from "../../lib/date";
import { TINT_MS } from "../../lib/motion";
import { useKeptFocus } from "../../lib/taskFocus";
import { useCoarsePointer } from "../../lib/useMediaQuery";
import { useTaskActions } from "../../lib/useTaskActions";
import { useTaskCompletion } from "../../lib/useTaskCompletion";
import { Button, useToast } from "../../ui";
import { SubtaskRing } from "../board/TaskMeta";
import { CompleteButton } from "./CompleteButton";
import { useDraftSender } from "./drafts";
import { SubtaskAssignee } from "./SubtaskAssignee";
import { useTaskGone } from "./taskGone";

export interface SubtasksSectionProps {
  task: Task;
  onOpenTask: (identifier: string) => void;
}

const SUBTASK_ROWS = {
  selector: "[data-subtask-open]",
  keyOf: (el: HTMLElement) => el.closest<HTMLElement>("li")?.dataset.taskId ?? "",
};

export function SubtasksSection({ task, onOpenTask }: SubtasksSectionProps) {
  const { data: subtasks = [] } = useTaskSubtasks(task.id);
  const { data: settings } = useSettings();
  const multiUser = useMultiUser();
  const coarse = useCoarsePointer();
  const tz = settings?.personal.timezone ?? "UTC";
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);

  const gone = useTaskGone();
  const createTask = useCreateTask();
  const toggleDone = useTaskCompletion();
  const actions = useTaskActions();
  const reorderTasks = useReorderTasks();
  const { toast } = useToast();

  const draft = useDraftSender(`${task.id}:subtask`, " ");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [lastMovedId, setLastMovedId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  useKeptFocus(listRef, SUBTASK_ROWS);
  const settledTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (settledTimerRef.current !== undefined) window.clearTimeout(settledTimerRef.current);
    },
    [],
  );

  const markSettled = (id: string) => {
    setLastMovedId(id);
    if (settledTimerRef.current !== undefined) window.clearTimeout(settledTimerRef.current);
    settledTimerRef.current = window.setTimeout(() => {
      settledTimerRef.current = undefined;
      setLastMovedId(null);
    }, TINT_MS);
  };

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    const title = (draft.value ?? "").trim();
    if (!title || gone || createTask.isPending || draft.sending) return;
    const idempotencyKey = draft.beginSend(title);
    if (!idempotencyKey) return;
    const result = await sendIdempotent(idempotencyKey, draft.changeSendKey, (key) =>
      createTask.mutateAsync({ title, parentTaskId: task.id, idempotencyKey: key }),
    );
    if (result.ok) {
      draft.succeedSend(title);
      return;
    }
    // Whatever was typed since then stays, behind the title that failed.
    draft.failSend(title);
    toast({
      title: "Could not add subtask",
      description: result.gone
        ? IDEMPOTENCY_GONE_MESSAGE
        : errorMessage(result.error, "Failed to create subtask."),
      variant: "danger",
      ...(result.gone
        ? {}
        : {
            group: {
              key: "failed:subtask",
              title: (count: number) => `Could not add ${count} subtasks`,
            },
          }),
    });
  };

  const commitOrder = async (nextIds: string[]) => {
    try {
      await reorderTasks.mutateAsync({ ids: nextIds, parentTaskId: task.id });
    } catch (err) {
      toast({
        title: "Could not reorder subtasks",
        description: errorMessage(err, "Failed to reorder subtasks."),
        variant: "danger",
        group: {
          key: "failed:subtask-reorder",
          title: (count) => `Could not reorder ${count} subtask lists`,
        },
      });
    }
  };

  const moveByOffset = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= subtasks.length) return;
    const ids = subtasks.map((s) => s.id);
    const moved = ids[index];
    if (!moved) return;
    ids.splice(index, 1);
    ids.splice(target, 0, moved);
    markSettled(moved);
    void commitOrder(ids);
    requestAnimationFrame(() => {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-subtask-id="${moved}"] [data-subtask-open]`)
        ?.focus();
    });
  };

  const handleDropOn = (targetId: string) => {
    if (!draggingId || draggingId === targetId) {
      setDraggingId(null);
      setDragOverId(null);
      return;
    }
    const ids = subtasks.map((s) => s.id);
    const fromIdx = ids.indexOf(draggingId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, draggingId);
    markSettled(draggingId);
    setDraggingId(null);
    setDragOverId(null);
    void commitOrder(ids);
  };

  const handleRowKeyDown = (e: KeyboardEvent<HTMLLIElement>, index: number) => {
    if (gone) return;
    if (e.altKey && e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      moveByOffset(index, -1);
    } else if (e.altKey && e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      moveByOffset(index, 1);
    }
  };

  return (
    <section aria-label="Subtasks" className="group/subtasks">
      {subtasks.length > 0 && (
        <div className="mb-1 flex h-6 items-center gap-2 pointer-coarse:h-auto pointer-coarse:min-h-7">
          <h3 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
            Subtasks
          </h3>
          <span className="text-xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {task.progress.done} of {task.progress.total}
          </span>
          {subtasks.length > 1 && (
            <span className="ml-auto text-2xs text-ink-muted opacity-0 transition-opacity duration-100 ease-out group-hover/subtasks:opacity-100 pointer-coarse:hidden">
              Drag or Alt+↑/↓ to reorder
            </span>
          )}
        </div>
      )}

      {subtasks.length > 0 && (
        <ul ref={listRef} aria-label="Subtasks list">
          {subtasks.map((sub, index) => {
            const isDone = sub.status === "done";
            const fromIdx = draggingId ? subtasks.findIndex((s) => s.id === draggingId) : -1;
            const isDragOver = dragOverId === sub.id && Boolean(draggingId) && draggingId !== sub.id;
            const dueText = !isDone && sub.dueAt ? formatDue(sub.dueAt, { tz, timeFormat }) : null;
            const overdue = !isDone && dueState(sub.dueAt, { tz }) === "overdue";
            return (
              <li
                key={sub.id}
                data-subtask-id={sub.id}
                data-task-id={sub.id}
                draggable={!gone}
                onDragStart={(e) => {
                  setDraggingId(sub.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", sub.id);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (draggingId && draggingId !== sub.id) {
                    setDragOverId(sub.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverId === sub.id) setDragOverId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOn(sub.id);
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                onKeyDown={(e) => handleRowKeyDown(e, index)}
                className={cn(
                  "group/sub relative -mx-1.5 flex h-7 items-center rounded-[var(--radius-md)] px-px transition-colors duration-100 hover:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)]",
                  draggingId === sub.id && "opacity-40",
                  isDragOver && fromIdx > index && "shadow-[inset_0_2px_0_0_var(--tb-accent)]",
                  isDragOver && fromIdx < index && "shadow-[inset_0_-2px_0_0_var(--tb-accent)]",
                  lastMovedId === sub.id && "tb-row-settled",
                )}
              >
                <span
                  aria-hidden="true"
                  title="Drag to reorder"
                  className="absolute -left-3.5 top-1/2 flex h-6 w-3.5 -translate-y-1/2 cursor-grab items-center justify-center text-ink-muted opacity-0 transition-opacity duration-100 group-hover/sub:opacity-70 group-focus-within/sub:opacity-70 active:cursor-grabbing"
                >
                  <GripVertical className="h-3 w-3" />
                </span>

                <CompleteButton task={sub} disabled={gone} onToggle={() => toggleDone(sub, !isDone)} />

                <div
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-center gap-1.5",
                    !coarse && subtasks.length > 1 && !gone && "pr-12",
                  )}
                >
                  <button
                    type="button"
                    data-subtask-open=""
                    title={sub.identifier}
                    onClick={() => onOpenTask(sub.identifier)}
                    className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] pl-[3px] text-left text-sm pointer-coarse:text-[length:var(--tb-text-body)]"
                  >
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        isDone ? "text-ink-muted line-through decoration-ink-muted/60" : "text-ink",
                      )}
                    >
                      {sub.title ?? "Untitled task"}
                    </span>
                    {sub.progress.total > 0 && (
                      <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
                        <SubtaskRing progress={sub.progress} />
                        {sub.progress.done}/{sub.progress.total}
                      </span>
                    )}
                  </button>
                  {multiUser && sub.assignee && (
                    <SubtaskAssignee
                      sub={sub}
                      coarse={coarse}
                      onOpenTask={() => onOpenTask(sub.identifier)}
                      onPick={(user) => actions.setAssignee(sub, user?.id ?? null, user)}
                    />
                  )}
                  {dueText && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenTask(sub.identifier);
                      }}
                      className={cn(
                        "shrink-0 cursor-pointer pr-[5px] text-xs tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]",
                        overdue ? "text-danger" : "text-ink-muted",
                      )}
                    >
                      {dueText}
                    </button>
                  )}
                </div>

                {subtasks.length > 1 && !gone && (
                  // Over the end of the row, so nothing in it moves.
                  <div className="absolute inset-y-0 right-0.5 flex items-center bg-surface-hover opacity-0 group-hover/sub:opacity-100 has-focus-visible:opacity-100 pointer-coarse:hidden">
                    <button
                      type="button"
                      aria-label={`Move ${sub.identifier} up`}
                      disabled={index === 0}
                      onClick={() => moveByOffset(index, -1)}
                      className="flex h-6 w-6 items-center justify-center rounded text-ink-muted hover:bg-surface-active hover:text-ink disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${sub.identifier} down`}
                      disabled={index === subtasks.length - 1}
                      onClick={() => moveByOffset(index, 1)}
                      className="flex h-6 w-6 items-center justify-center rounded text-ink-muted hover:bg-surface-active hover:text-ink disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <form
        onSubmit={handleAdd}
        className="-mx-1.5 flex h-7 items-center rounded-[var(--radius-md)] px-1.5 transition-colors duration-100 hover:bg-surface-hover/60 focus-within:shadow-[0_0_0_1px_var(--tb-accent)] focus-within:hover:bg-transparent pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-2"
      >
        <Plus
          className="h-3.5 w-3.5 shrink-0 text-ink-muted pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
          aria-hidden="true"
        />
        <input
          data-draft-key={`${task.id}:subtask`}
          aria-label="Add subtask"
          placeholder="Add subtask"
          maxLength={500}
          value={draft.value ?? ""}
          onChange={(e) => draft.setValue(e.target.value || null)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent px-2 text-xs text-ink outline-none placeholder:text-ink-muted pointer-coarse:px-2.5 pointer-coarse:text-[length:var(--tb-text-input)]"
        />
        {(draft.value ?? "").trim() && (
          <Button
            type="submit"
            size="sm"
            variant="ghost"
            disabled={gone}
            loading={createTask.isPending}
            className="-mr-1 h-5 text-ink pointer-coarse:-mr-2 pointer-coarse:h-[var(--tb-hit-sm)]"
          >
            Add
          </Button>
        )}
      </form>
    </section>
  );
}
