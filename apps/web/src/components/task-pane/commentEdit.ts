import { type DraftState, isDirty } from "./draftState";

/** What Escape does to the comment editor: a conflict is never dismissed by it. */
export type CommentEditEscapeAction = "keep-open" | "close" | "keep-draft";

export function commentEditEscapeAction(edit: DraftState): CommentEditEscapeAction {
  if (edit.theirs !== null) return "keep-open";
  return isDirty(edit) ? "keep-draft" : "close";
}

export function canSaveCommentEdit(edit: DraftState): boolean {
  return edit.theirs === null && edit.base !== null && edit.text.trim().length > 0;
}

export type OrphanCommentEdit = { commentId: string; value: string };

/** Edit drafts whose comment is no longer in the loaded comments list. */
export function orphanCommentEditDrafts(
  taskDrafts: Array<{ field: string; value: string }>,
  commentIds: Iterable<string>,
): OrphanCommentEdit[] {
  const ids = new Set(commentIds);
  return taskDrafts.flatMap(({ field, value }) => {
    const match = /^comment-edit:(.+)$/.exec(field);
    if (!match?.[1] || ids.has(match[1])) return [];
    return [{ commentId: match[1], value }];
  });
}
