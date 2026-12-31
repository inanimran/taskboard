import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@taskboard/client";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useBulkTasks } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import {
  markAssignmentsSeen,
  useBoard,
  useBoards,
  useDuplicateTask,
  useMe,
  useTaskBreadcrumb,
  useTaskSubtasks,
} from "../../api/hooks";
import {
  actionIdempotencyKey,
  IDEMPOTENCY_GONE_MESSAGE,
  type IdempotentAttempt,
  sendIdempotent,
} from "../../api/idempotency";
import { apiOf } from "../../api/scope";
import { noteMotion } from "../../lib/motion";
import { useOpenTask } from "../../lib/useOpenTask";
import { useTaskActions } from "../../lib/useTaskActions";
import { useToast } from "../../ui";
import { useUndoToast } from "../board/undo";
import { usePaneKeys } from "../task-keys/paneKeys";
import { CommentComposer } from "./CommentComposer";
import { DeletedNotice } from "./DeletedNotice";
import {
  duplicateTaskAction,
  duplicateTaskVersion,
  keepKnownDuplicateVersion,
  sameDuplicateTaskVersion,
} from "./duplicateTaskAction";
import { AttachmentsSection } from "./files/AttachmentsSection";
import { DropBox } from "./files/DropBox";
import { PaneFilesProvider } from "./files/paneFiles";
import { HistorySection } from "./HistorySection";
import { MoveTaskDialog } from "./MoveTaskDialog";
import { UploadStatus } from "./SaveStatus";
import { SubtasksSection } from "./SubtasksSection";
import { TaskFields, type TaskFieldsHandle } from "./TaskFields";
import { NotesHeading, TaskNotes } from "./TaskNotes";
import { TaskPaneHeader } from "./TaskPaneHeader";
import { TaskTitleEditor } from "./TaskTitleEditor";
import { TaskGoneContext } from "./taskGone";

export interface TaskPaneContentProps {
  task: Task;
  commentId?: string;
  isPlaceholderData?: boolean;
  /** The task was deleted elsewhere while it was open. */
  gone?: boolean;
  /** A line under the header. */
  notice?: ReactNode;
  onClose: () => void;
}

export function TaskPaneContent({
  task,
  commentId,
  isPlaceholderData = false,
  gone = false,
  notice,
  onClose,
}: TaskPaneContentProps) {
  const qc = useQueryClient();
  const { openTask } = useOpenTask();
  const { toast } = useToast();
  const { data: me } = useMe();

  const { data: board } = useBoard(task.boardId);
  const { data: boards = [] } = useBoards();
  const { data: breadcrumb = [] } = useTaskBreadcrumb(task.id);
  const { data: subtasks } = useTaskSubtasks(task.id);

  const duplicateTask = useDuplicateTask();
  const bulk = useBulkTasks();
  const undoToast = useUndoToast();
  const actions = useTaskActions();

  const [moveOpen, setMoveOpen] = useState(false);
  const [targetBoardId, setTargetBoardId] = useState("");

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const setScroller = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    setPane(element?.closest<HTMLElement>("[data-task-pane]") ?? null);
  }, []);
  const titleInputRef = useRef<HTMLTextAreaElement | null>(null);
  const fieldsRef = useRef<TaskFieldsHandle>(null);
  const duplicateAttemptRef = useRef<
    (IdempotentAttempt & { version: ReturnType<typeof duplicateTaskVersion> }) | null
  >(null);
  const duplicateTaskIdRef = useRef(task.id);

  // Only focus the title on open for untitled tasks; otherwise keep focus free so one Esc closes the pane.
  const isUntitled = !task.title?.trim();
  useEffect(() => {
    if (!isUntitled) return;
    const id = requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [isUntitled]);

  useEffect(() => {
    if (duplicateTaskIdRef.current === task.id) return;
    duplicateTaskIdRef.current = task.id;
    duplicateAttemptRef.current = null;
  }, [task.id]);

  // Opening a task assigned to me clears its "Assigned to you" notice once.
  const markedSeenRef = useRef<string | null>(null);
  const viewerId = me?.user?.id;
  useEffect(() => {
    if (gone || !viewerId) return;
    if (task.assigneeId !== viewerId || task.assignmentSeenAt !== null) return;
    if (markedSeenRef.current === task.id) return;
    markedSeenRef.current = task.id;
    void markAssignmentsSeen(qc, [task.id]).catch((error: unknown) => {
      toast({
        title: "Could not mark the assignment as seen",
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:assignment-seen",
          title: (count) => `Could not mark ${count} assignments as seen`,
        },
      });
    });
  }, [gone, viewerId, task.id, task.assigneeId, task.assignmentSeenAt, qc, toast]);

  const handleDuplicate = async () => {
    const version = duplicateTaskVersion(task, subtasks);
    const previous = duplicateAttemptRef.current;
    const attempt =
      previous && sameDuplicateTaskVersion(previous.version, version)
        ? { ...previous, version: keepKnownDuplicateVersion(previous.version, version) }
        : { ...actionIdempotencyKey(null, duplicateTaskAction(version)), version };
    duplicateAttemptRef.current = attempt;
    const result = await sendIdempotent(
      attempt.key,
      (key) => {
        duplicateAttemptRef.current = { action: attempt.action, key, version: attempt.version };
      },
      (idempotencyKey) => duplicateTask.mutateAsync({ idOrKey: task.id, idempotencyKey }),
    );
    if (result.ok) {
      duplicateAttemptRef.current = null;
      const res = result.value;
      toast({ title: `Duplicated as ${res.task.identifier}`, variant: "success" });
      openTask(res.task.identifier);
      return;
    }
    toast({
      title: "Could not duplicate task",
      description: result.gone
        ? IDEMPOTENCY_GONE_MESSAGE
        : errorMessage(result.error, "Failed to duplicate task."),
      variant: "danger",
      ...(result.gone
        ? {}
        : {
            group: {
              key: "failed:duplicate",
              title: (count) => `Could not duplicate ${count} tasks`,
            },
          }),
    });
  };

  const handleDelete = () => {
    const parent = breadcrumb.at(-1);
    actions.remove(task, () => openTask(task.identifier));
    if (parent) openTask(parent.identifier);
    else onClose();
  };

  usePaneKeys({
    taskId: task.id,
    gone,
    editTitle: () => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    },
    openField: (kind) => fieldsRef.current?.open(kind),
    remove: handleDelete,
  });

  const otherBoards = boards.filter((b) => b.id !== task.boardId && !b.archivedAt);

  const openMoveDialog = () => {
    setTargetBoardId(otherBoards[0]?.id ?? "");
    setMoveOpen(true);
  };

  const handleMoveToBoard = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetBoardId) return;
    try {
      // The bulk edit moves one task the same way, and can be undone with its old number, stage and labels.
      const { batchId } = await bulk.mutateAsync({ ids: [task.id], boardId: targetBoardId });
      // Moved either way; without this answer only its new number is unknown.
      const moved = await apiOf(qc)
        .tasks.get(task.id)
        .catch(() => null);
      setMoveOpen(false);
      const board = otherBoards.find(({ id }) => id === targetBoardId);
      const title = `Moved to ${moved?.identifier ?? board?.name ?? "another board"}`;
      if (batchId) {
        undoToast({
          title,
          undoMessage: `Moved ${task.identifier} back`,
          undo: () =>
            apiOf(qc)
              .tasks.undoBatch(batchId)
              .finally(() => noteMotion(task.id, "move")),
          onUndone: () => openTask(task.identifier),
        });
      } else toast({ title, variant: "success" });
      openTask(moved?.identifier ?? task.id);
    } catch (err) {
      toast({
        title: "Could not move task",
        description: errorMessage(err, "Failed to move task."),
        variant: "danger",
        group: {
          key: "failed:move-task",
          title: (count) => `Could not move ${count} tasks`,
        },
      });
    }
  };

  return (
    <TaskGoneContext value={gone}>
      <PaneFilesProvider task={task} pane={pane}>
        <TaskPaneHeader
          task={task}
          boardName={board?.name}
          breadcrumb={breadcrumb}
          canMoveBoard={!task.parentTaskId && otherBoards.length > 0}
          onOpenTask={openTask}
          onDuplicate={() => void handleDuplicate()}
          onOpenMove={openMoveDialog}
          onDelete={handleDelete}
          onClose={onClose}
        />

        {notice}
        <DeletedNotice task={task} parents={breadcrumb} />

        <div
          ref={setScroller}
          data-pane-scroll=""
          onScroll={(e) => {
            const pane = e.currentTarget.parentElement;
            if (pane) pane.dataset.scrolled = String(e.currentTarget.scrollTop > 0);
          }}
          className="tb-scroll-thin relative min-h-0 flex-1 overflow-y-auto overscroll-contain pl-[max(20px,env(safe-area-inset-left))] pr-[max(calc(20px-var(--tb-gutter)),env(safe-area-inset-right))] pt-2 [scrollbar-gutter:stable] pb-6"
        >
          <div key={task.id} className="tb-pane-switch">
            <TaskTitleEditor
              task={task}
              titleInputRef={titleInputRef}
              onToggleStatus={() => actions.toggleDone(task, task.status !== "done")}
              onClose={onClose}
            />
            <div className="mt-4">
              <TaskFields task={task} ref={fieldsRef} />
            </div>
            <DropBox place="notes" className="mt-6">
              <NotesHeading />
              <TaskNotes task={task} isPlaceholderData={isPlaceholderData} />
            </DropBox>
            <AttachmentsSection task={task} />
            <div className="mt-6">
              <SubtasksSection task={task} onOpenTask={openTask} />
            </div>
            <div className="mt-8">
              <HistorySection task={task} commentId={commentId} isPlaceholderData={isPlaceholderData} />
            </div>
          </div>
        </div>

        <CommentComposer
          task={task}
          boardArchived={Boolean(board?.archivedAt)}
          onPosted={() => {
            const scroller = scrollRef.current;
            if (scroller) scroller.scrollTop = scroller.scrollHeight;
          }}
        />

        <MoveTaskDialog
          task={task}
          open={moveOpen && !gone}
          onOpenChange={setMoveOpen}
          otherBoards={otherBoards}
          targetBoardId={targetBoardId}
          onTargetBoardChange={setTargetBoardId}
          isPending={bulk.isPending}
          onSubmit={handleMoveToBoard}
        />
        <UploadStatus />
      </PaneFilesProvider>
    </TaskGoneContext>
  );
}
