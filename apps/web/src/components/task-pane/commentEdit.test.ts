import { describe, expect, it } from "vitest";
import { canSaveCommentEdit, commentEditEscapeAction, orphanCommentEditDrafts } from "./commentEdit";
import { openDraft, serverChanged, typed } from "./draftState";

describe("comment edit Escape", () => {
  it("closes an unchanged editor", () => {
    expect(commentEditEscapeAction(openDraft("old", null))).toBe("close");
  });

  it("keeps changed text as a draft", () => {
    const changed = typed(openDraft("old", null), "new");
    expect(commentEditEscapeAction(changed)).toBe("keep-draft");
  });

  it("never dismisses a conflict", () => {
    const conflict = serverChanged(typed(openDraft("old", null), "mine"), "theirs");
    expect(commentEditEscapeAction(conflict)).toBe("keep-open");
  });
});

describe("saving a comment edit", () => {
  it("needs non-empty text, a known base and no conflict", () => {
    expect(canSaveCommentEdit(typed(openDraft("old", null), "new"))).toBe(true);
    expect(canSaveCommentEdit(typed(openDraft("old", null), "   "))).toBe(false);
    expect(canSaveCommentEdit(openDraft("old", { value: "mine", base: null }))).toBe(false);
    expect(canSaveCommentEdit(serverChanged(typed(openDraft("old", null), "mine"), "theirs"))).toBe(false);
  });
});

describe("orphan comment edit drafts", () => {
  const drafts = [
    { field: "title", value: "Task title" },
    { field: "comment-edit:c1", value: "Edited c1" },
    { field: "comment-edit:gone", value: "Deleted comment edit" },
  ];

  it("finds edits of comments no longer loaded", () => {
    expect(orphanCommentEditDrafts(drafts, ["c1"])).toEqual([
      { commentId: "gone", value: "Deleted comment edit" },
    ]);
  });

  it("keeps edits whose comment is still present", () => {
    expect(orphanCommentEditDrafts(drafts, ["c1", "gone"])).toEqual([]);
  });
});
