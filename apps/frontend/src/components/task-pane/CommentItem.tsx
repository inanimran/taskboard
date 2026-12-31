import {
  StaleWriteError,
  type TaskAssigneeRef,
  type TaskComment,
  type UserListItem,
  type UserRole,
} from "@taskboard/client";
import { canManageMember } from "@taskboard/core/browser";
import { CircleQuestionMark, Link2, Paperclip, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, memo, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import {
  isOpenQuestion,
  useDeleteComment,
  useDismissComment,
  useRestoreComment,
  useUpdateComment,
} from "../../api/hooks";
import { questionWaitsFor } from "../../lib/assigning";
import { copyText } from "../../lib/clipboard";
import { cn } from "../../lib/cn";
import type { UploadPlace } from "../../lib/uploadQueue";
import { Button, Textarea, useToast } from "../../ui";
import { describeActor } from "../board/TaskMeta";
import { ActorIcon } from "../history/ChangeSummary";
import { useTextareaMentions } from "../mentions/useTextareaMentions";
import { canSaveCommentEdit, commentEditEscapeAction } from "./commentEdit";
import { ConflictNotice } from "./DraftNotices";
import { isDirty, openDraft } from "./draftState";
import { readDraft, useDraftKey, useStoredDraftRecord, writeDraftRecord } from "./drafts";
import { usePaneFiles, usePasteFiles, useUploadsAt } from "./files/paneFiles";
import { UploadRows } from "./files/UploadRow";
import { uploads } from "./files/uploads";
import { useKeepCaret } from "./keepCaret";
import { MarkdownView } from "./MarkdownView";
import { useTaskGone } from "./taskGone";

export const CommentItem = memo(function CommentItem({
  taskId,
  taskIdentifier,
  boardId,
  comment,
  boardArchived = false,
  ownUsername,
  ownUserId,
  ownRole = null,
  authorRole,
  assignee = null,
  users = [],
  time,
  timeTitle,
  settled = false,
}: {
  taskId: string;
  taskIdentifier: string;
  boardId: string;
  comment: TaskComment;
  boardArchived?: boolean;
  ownUsername: string | undefined;
  ownUserId: string | undefined;
  ownRole?: UserRole | null;
  authorRole?: UserRole;
  assignee?: TaskAssigneeRef | null;
  users?: readonly UserListItem[];
  time: string;
  timeTitle?: string;
  settled?: boolean;
}) {
  const gone = useTaskGone();
  const updateComment = useUpdateComment();
  const deleteComment = useDeleteComment();
  const restoreComment = useRestoreComment();
  const { toast, dismiss } = useToast();

  const draftName = `${taskId}:comment-edit:${comment.id}`;
  const draftKey = useDraftKey(draftName);
  const stored = useStoredDraftRecord(draftName);
  const [editing, setEditing] = useState(stored !== null);
  // Text not changed since editing began follows the comment; changed text conflicts with a new one.
  const draft = stored ? openDraft(comment.body, stored) : null;
  const hasDraft = Boolean(draft && isDirty(draft));
  const editFieldRef = useRef<HTMLTextAreaElement | null>(null);
  const itemRef = useRef<HTMLLIElement | null>(null);
  const hadFocusRef = useRef(false);
  const edit = editing ? (draft ?? openDraft(comment.body, null)) : null;
  const setEdit = (value: string, base: string | null) => writeDraftRecord(draftKey, { value, base });

  useEffect(() => {
    if (!editing) {
      // The field that had the focus is gone, so the keyboard goes on from its comment.
      if (hadFocusRef.current && document.activeElement === document.body) {
        itemRef.current?.focus({ preventScroll: true });
      }
      hadFocusRef.current = false;
      return;
    }
    hadFocusRef.current = true;
    const field = editFieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editing]);

  const mentions = useTextareaMentions({
    ref: editFieldRef,
    value: edit?.text ?? "",
    onChangeValue: (next) => {
      if (edit) setEdit(next, edit.base);
    },
    currentBoardId: boardId,
    currentTaskId: taskId,
  });
  const closeEdit = () => {
    for (const { id } of waiting) uploads.remove(id);
    writeDraftRecord(draftKey, null);
    setEditing(false);
  };
  const keepDraftAndClose = () => setEditing(false);
  const startEdit = () => {
    if (!draft || !hasDraft) setEdit(comment.body, comment.body);
    setEditing(true);
  };

  const place: UploadPlace = `edit:${comment.id}`;
  const { canAttach, pick, scope } = usePaneFiles();
  const waiting = useUploadsAt(place);
  const pasteFiles = usePasteFiles(place);
  useKeepCaret(editFieldRef, draftKey, edit?.text ?? "");
  const sameUser = ownUserId !== undefined && comment.authorUserId === ownUserId;
  const isOwn = !comment.authorLabel?.startsWith("token:") && sameUser;
  const canDelete =
    sameUser || (ownRole != null && authorRole != null && canManageMember(ownRole, authorRole));
  const actor = describeActor(comment.authorLabel ?? "System");
  const authorLabel = comment.authorLabel ? actor.name : isOwn ? (ownUsername ?? actor.name) : actor.name;

  const saveEdit = async (e?: FormEvent) => {
    e?.preventDefault();
    const body = (edit?.text ?? "").trim();
    if (!edit || edit.base === null || !canSaveCommentEdit(edit) || gone || updateComment.isPending) return;
    if (waiting.length > 0) return;
    try {
      const updated = await updateComment.mutateAsync({
        id: comment.id,
        patch: { body, expected: { body: edit.base } },
      });
      const latest = readDraft(draftKey);
      // A file that was chosen while this was being saved still goes into the text.
      const isDone = latest === null || latest.trim() === body;
      if (isDone && !uploads.all().some((upload) => upload.scope === scope && upload.place === place))
        closeEdit();
      else setEdit(latest ?? updated.body, updated.body);
    } catch (err) {
      if (err instanceof StaleWriteError) return;
      toast({
        title: "Could not update comment",
        description: errorMessage(err, "Failed to save comment."),
        variant: "danger",
        group: {
          key: "failed:comment-edit",
          title: (count) => `Could not update ${count} comments`,
        },
      });
    }
  };

  const handleDelete = () => {
    const deleting = deleteComment.mutateAsync(comment.id);
    const toastId = toast({
      title: "Comment deleted",
      undoMessage: "Comment restored",
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            await deleting;
          } catch {
            return false;
          }
          try {
            await restoreComment.mutateAsync(comment.id);
            return true;
          } catch (err) {
            if (isApiError(err) && err.status === 404) return false;
            if (isApiError(err) && (err.status === 0 || err.status >= 500)) return "failed";
            toast({
              title: "Could not restore comment",
              description: errorMessage(err, "Failed to restore comment."),
              variant: "danger",
              group: {
                key: "failed:comment-restore",
                title: (count) => `Could not restore ${count} comments`,
              },
            });
            return false;
          }
        },
      },
    });
    deleting.catch((err: unknown) => {
      dismiss(toastId);
      toast({
        title: "Could not delete comment",
        description: errorMessage(err, "Failed to delete comment."),
        variant: "danger",
        group: {
          key: "failed:comment-delete",
          title: (count) => `Could not delete ${count} comments`,
        },
      });
    });
  };

  const handleCopyLink = async () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("task", taskIdentifier);
      url.searchParams.set("comment", comment.id);
      await copyText(url.toString());
      toast({ title: "Link copied", variant: "success" });
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(
          err,
          err instanceof Error ? err.message : "Could not copy link to clipboard.",
        ),
        variant: "danger",
      });
    }
  };

  const actionClass =
    "flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)] pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]";

  return (
    <li
      ref={itemRef}
      tabIndex={-1}
      data-comment-id={comment.id}
      className={cn(
        "group/comment -mx-2 flex gap-2 rounded-[var(--radius-md)] px-2 py-1",
        settled && "tb-row-settled",
      )}
    >
      <ActorIcon agent={actor.agent} />
      <div className="min-w-0 flex-1">
        <div className="group/head relative flex h-5 items-center gap-2 text-sm pointer-coarse:h-auto pointer-coarse:min-h-6 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-6">
          <span className="min-w-0 truncate font-medium text-ink">{authorLabel}</span>
          {!editing && hasDraft && (
            <span
              className="shrink-0 text-xs text-warning pointer-coarse:text-[length:var(--tb-text-secondary)]"
              title="Your unsaved edit is kept as a draft. Choose Edit to continue."
            >
              {draft?.theirs !== null ? "Draft needs review" : "Unsaved draft"}
            </span>
          )}
          <span
            className={cn(
              "ml-auto shrink-0 text-xs text-ink-muted tabular-nums transition-opacity duration-100 pointer-coarse:text-[length:var(--tb-text-secondary)]",
              !edit &&
                "group-hover/comment:opacity-0 group-has-[button:focus]/head:opacity-0 pointer-coarse:opacity-100!",
            )}
            title={timeTitle ?? new Date(comment.createdAt).toLocaleString()}
          >
            {/* Answering or dismissing a question touches it as well, so that says nothing about its text. */}
            {!comment.needsAnswer && comment.updatedAt !== comment.createdAt && "edited · "}
            {time}
          </span>
          {!edit && (
            // In place of the time, which matters less once the pointer is here.
            <span className="absolute inset-y-0 right-0 flex items-center pl-2 opacity-0 transition-opacity duration-100 group-hover/comment:opacity-100 focus-within:opacity-100 pointer-coarse:hidden">
              <button
                type="button"
                aria-label="Copy link"
                title="Copy link"
                onClick={() => void handleCopyLink()}
                className={cn(actionClass, "hover:bg-surface-hover hover:text-ink")}
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {isOwn && (
                <button
                  type="button"
                  aria-label="Edit comment"
                  disabled={gone}
                  onClick={startEdit}
                  className={cn(actionClass, "hover:bg-surface-hover hover:text-ink")}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  aria-label="Delete comment"
                  disabled={gone}
                  onClick={() => void handleDelete()}
                  className={cn(actionClass, "hover:bg-danger-soft hover:text-danger")}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </span>
          )}
        </div>

        {edit ? (
          <form onSubmit={saveEdit} data-drop={place} className="mt-1.5 space-y-2">
            {edit.theirs !== null && (
              <ConflictNotice
                label="comment"
                theirs={edit.theirs}
                onKeepMine={() => setEdit(edit.text, comment.body)}
                onTakeTheirs={() => setEdit(comment.body, comment.body)}
              />
            )}
            <UploadRows list={waiting} />
            <Textarea
              ref={editFieldRef}
              onPaste={pasteFiles}
              data-draft-key={draftName}
              rows={2}
              aria-label="Edit comment"
              value={edit.text}
              onChange={(e) => setEdit(e.target.value, edit.base)}
              onKeyDown={(e) => {
                if (mentions.handleKeyDown(e)) return;
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void saveEdit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  const action = commentEditEscapeAction(edit);
                  if (action === "keep-open") return;
                  if (action === "close") closeEdit();
                  else keepDraftAndClose();
                }
              }}
              {...mentions.textareaProps}
            />
            {mentions.menu}
            <div className="flex items-center gap-1.5">
              <Button
                type="submit"
                size="sm"
                variant="primary"
                disabled={gone || !canSaveCommentEdit(edit) || waiting.length > 0}
                title={waiting.length > 0 ? "Waiting for uploads to finish" : undefined}
                loading={updateComment.isPending}
              >
                Save
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => closeEdit()}>
                Cancel
              </Button>
              {canAttach && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => pick(place)}
                >
                  <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                  Attach
                </Button>
              )}
            </div>
          </form>
        ) : (
          <>
            <MarkdownView
              value={comment.body}
              mentions={comment.mentions}
              files={comment.files}
              sourceTaskId={taskId}
              className="tb-in-comment text-sm text-ink pointer-coarse:text-[length:var(--tb-text-body)] [&_:is(p,ul,ol,pre,blockquote)]:my-1.5"
            />
            {/* Trying again opens the comment, whose text the file goes into. */}
            <UploadRows list={waiting} onRetry={startEdit} className="my-1.5" />
            {!boardArchived && (
              <QuestionState
                comment={comment}
                assignee={assignee}
                users={users}
                viewer={ownUserId ? { id: ownUserId, username: ownUsername, role: ownRole } : null}
              />
            )}
            <div className="hidden items-center -ml-2 pointer-coarse:flex">
              <button
                type="button"
                aria-label="Copy link"
                title="Copy link"
                onClick={() => void handleCopyLink()}
                className={cn(actionClass, "hover:bg-surface-hover hover:text-ink")}
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {isOwn && (
                <button
                  type="button"
                  aria-label="Edit comment"
                  disabled={gone}
                  onClick={startEdit}
                  className={cn(actionClass, "hover:bg-surface-hover hover:text-ink")}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  aria-label="Delete comment"
                  disabled={gone}
                  onClick={() => void handleDelete()}
                  className={cn(actionClass, "hover:bg-danger-soft hover:text-danger")}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </li>
  );
});

/** Under an agent's question: that it waits for an answer, until there is one or it is dismissed. */
function QuestionState({
  comment,
  assignee,
  users,
  viewer,
}: {
  comment: TaskComment;
  assignee: TaskAssigneeRef | null;
  users: readonly UserListItem[];
  viewer: { id?: string | null; username?: string; role?: string | null } | null;
}) {
  const gone = useTaskGone();
  const dismissComment = useDismissComment();
  const { toast } = useToast();
  if (!comment.needsAnswer || comment.answeredAt) return null;

  const change = (dismissed: boolean) => {
    dismissComment.mutate(
      { id: comment.id, dismissed },
      {
        onError: (err) =>
          toast({
            title: dismissed ? "Could not dismiss the question" : "Could not bring the question back",
            description: errorMessage(err, "Please try again."),
            variant: "danger",
            group: {
              key: "failed:comment-dismiss",
              title: (count) => `Could not update ${count} questions`,
            },
          }),
      },
    );
  };
  const isOpen = isOpenQuestion(comment);
  return (
    <div className="flex h-6 items-center gap-1 text-xs pointer-coarse:h-auto pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-secondary)]">
      {isOpen ? (
        <span className="flex items-center gap-1 font-medium text-warning">
          <CircleQuestionMark className="h-3 w-3" aria-hidden="true" />
          {questionWaitsFor(comment, assignee, users, viewer)}
        </span>
      ) : (
        <span className="text-ink-muted">Question dismissed</span>
      )}
      <Button size="sm" variant="ghost" disabled={gone} onClick={() => change(isOpen)}>
        {isOpen ? "Dismiss" : "Undo"}
      </Button>
    </div>
  );
}
