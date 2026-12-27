import type { Task, TaskBreadcrumbItem } from "@taskboard/client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import { useBoard, useRestoreTask } from "../../api/hooks";
import { Button } from "../../ui";
import { deletedBoardRefusal, type RestoreRefusal, restoreRefusal } from "./deletedTask";
import { useTaskGone } from "./taskGone";
import { UnsavedTexts } from "./UnsavedTexts";

/**
 * Says that the open task was deleted elsewhere, and brings it back. Shows nothing while the task is there,
 * but has to be mounted then: screen readers only announce what is added to a region they already know.
 */
export function DeletedNotice({ task, parents }: { task: Task; parents: readonly TaskBreadcrumbItem[] }) {
  const gone = useTaskGone();
  const restore = useRestoreTask();
  const board = useBoard(task.boardId);
  const boardDeleted = isApiError(board.error) && board.error.status === 404;
  const [refused, setRefused] = useState<RestoreRefusal | null>(null);
  const shown = boardDeleted ? deletedBoardRefusal : refused;
  const noticeRef = useRef<HTMLDivElement | null>(null);
  const cameFromRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!gone) setRefused(null);
  }, [gone]);

  // The notice takes room above the text. Scrolled, the line being written still stays where it is.
  useLayoutEffect(() => {
    if (!gone) return;
    const notice = noticeRef.current;
    const scroller = notice?.parentElement?.querySelector("[data-pane-scroll]");
    if (!notice || !scroller || scroller.scrollTop === 0) return;
    const height = notice.offsetHeight;
    scroller.scrollTop += height;
    return () => {
      scroller.scrollTop -= height;
    };
  }, [gone]);

  const bringBack = async () => {
    try {
      await restore.mutateAsync(shown?.parent ?? task.id);
      setRefused(null);
      const before = cameFromRef.current;
      if (noticeRef.current?.contains(document.activeElement) && before?.isConnected) {
        before.focus({ preventScroll: true });
      }
    } catch (error) {
      const status = isApiError(error) ? error.status : 0;
      const message = errorMessage(error, "The task could not be restored. Please try again.");
      const isMissing = status === 404 && isApiError((await board.refetch()).error);
      setRefused(
        restoreRefusal(
          { status, message },
          { boardDeleted: isMissing, parents: parents.map(({ identifier }) => identifier) },
        ),
      );
    }
  };

  const title = `${task.identifier} was deleted`;
  return (
    <>
      <p role="status" className="sr-only">
        {gone && (shown ? `${title}. ${shown.reason}` : title)}
      </p>
      {gone && (
        <div
          ref={noticeRef}
          className="max-h-[50%] shrink-0 overflow-y-auto border-y border-warning/40 bg-warning-soft px-5 py-1.5 text-xs text-ink pointer-coarse:px-4 pointer-coarse:text-[length:var(--tb-text-secondary)]"
        >
          <div className="flex min-h-6 items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium">{title}</p>
              {shown && <p className="text-ink-secondary">{shown.reason}</p>}
            </div>
            {!shown?.final && (
              <Button
                size="sm"
                variant="secondary"
                loading={restore.isPending}
                // The focus and the cursor stay in the text that is being written.
                onMouseDown={(event) => event.preventDefault()}
                onFocus={(event) => {
                  if (event.relatedTarget instanceof HTMLElement) cameFromRef.current = event.relatedTarget;
                }}
                onClick={() => void bringBack()}
                className="shrink-0"
              >
                {shown?.parent ? `Restore ${shown.parent}` : "Restore"}
              </Button>
            )}
          </div>
          {shown?.final && <UnsavedTexts taskId={task.id} />}
        </div>
      )}
    </>
  );
}
