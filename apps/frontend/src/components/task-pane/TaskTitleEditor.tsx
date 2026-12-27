import type { Task } from "@taskboard/client";
import { TASK_TITLE_MAX } from "@taskboard/core/browser";
import type { RefObject } from "react";
import { useStages } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { CompleteButton } from "./CompleteButton";
import { ConflictNotice, SaveError } from "./DraftNotices";
import { SaveStatus } from "./SaveStatus";
import { useTaskText } from "./saving";
import { useTaskGone } from "./taskGone";
import { useAutosize } from "./useAutosize";

export interface TaskTitleEditorProps {
  task: Task;
  titleInputRef: RefObject<HTMLTextAreaElement | null>;
  onToggleStatus: () => void;
  onClose: () => void;
}

export function TaskTitleEditor({ task, titleInputRef, onToggleStatus, onClose }: TaskTitleEditorProps) {
  const gone = useTaskGone();
  const stagesQuery = useStages(task.boardId);
  const stages = stagesQuery.data ?? [];
  const stagesLoading = Boolean(task.stageId) && stagesQuery.data === undefined;
  const titleField = useTaskText({ task, field: "title", fieldRef: titleInputRef });
  useAutosize(titleInputRef, titleField.text);

  const stageIndex = task.stageId ? stages.findIndex((s) => s.id === task.stageId) : -1;
  const stage = stages[stageIndex];
  const isDone = task.status === "done";

  return (
    <div className="space-y-2">
      <SaveStatus field={titleField} />

      {titleField.theirs !== null && (
        <ConflictNotice
          label="title"
          theirs={titleField.theirs}
          onKeepMine={titleField.keepMine}
          onTakeTheirs={titleField.takeTheirs}
        />
      )}

      <div className="flex items-start pointer-coarse:gap-1">
        <CompleteButton
          task={task}
          stage={
            stage && { index: stageIndex, count: stages.length, color: stage.color ?? null, name: stage.name }
          }
          stageLoading={stagesLoading}
          disabled={gone}
          onToggle={onToggleStatus}
          className="-ml-[5px] mt-0.5 pointer-coarse:-ml-2 pointer-coarse:-mt-1.5"
        />
        <textarea
          ref={titleInputRef}
          data-draft-key={`${task.id}:title`}
          aria-label="Task title"
          rows={1}
          maxLength={TASK_TITLE_MAX}
          placeholder="Untitled task"
          value={titleField.text}
          onFocus={titleField.onFocus}
          onBlur={titleField.onBlur}
          onChange={(e) => {
            titleField.onChange(e.target.value.replace(/[\r\n]+/g, " "));
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.ctrlKey || e.metaKey) {
                void titleField.commit();
              } else {
                e.currentTarget.blur();
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (titleField.unsaved) {
                titleField.revert();
                e.currentTarget.blur();
              } else {
                onClose();
              }
            }
          }}
          className={cn(
            "-mr-1 -ml-px block min-w-0 flex-1 resize-none overflow-hidden rounded-[var(--radius-md)] bg-transparent px-1 text-xl font-semibold tracking-[-0.01em] [field-sizing:content] pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7",
            "transition-colors duration-100 placeholder:font-normal placeholder:text-ink-muted hover:bg-surface-hover/60",
            "focus:bg-transparent focus:shadow-[0_0_0_1px_var(--tb-accent)] focus:outline-none",
            isDone ? "text-ink-muted" : "text-ink",
          )}
        />
      </div>
      {titleField.error && <SaveError message={titleField.error} onRetry={() => void titleField.commit()} />}
    </div>
  );
}
