import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  countMentionedIn,
  createBoard,
  createComment,
  createTask,
  createTestCtx,
  deleteComment,
  deleteTask,
  duplicateTask,
  getActivityFeed,
  getAgentChanges,
  getTask,
  listActivity,
  listMentionedIn,
  moveTask,
  restoreComment,
  restoreTask,
  updateComment,
  updateTask,
} from "../index";
import * as schema from "../schema";

function mentioned(targetId: string, ctx: ReturnType<typeof createTestCtx>) {
  return listActivity(ctx, { taskId: targetId, limit: 50 }).filter(
    (entry) => entry.action === "task.mentioned",
  );
}

describe("task mentions", () => {
  it("keeps one entry per text and target through autosaves", () => {
    const ctx = createTestCtx({ actor: "alex" });
    const board = createBoard(ctx, { name: "Alpha", key: "ALP" });
    const first = createTask(ctx, { boardId: board.id, title: "First" });
    const second = createTask(ctx, { boardId: board.id, title: "Second" });
    const source = createTask(ctx, {
      boardId: board.id,
      title: "Source",
      notes: `See @ALP-1 and @ALP-1 and @ALP-2`,
    });
    expect(source.mentions?.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
    expect(mentioned(first.id, ctx)).toHaveLength(1);
    expect(mentioned(second.id, ctx)).toHaveLength(1);

    updateTask(ctx, source.id, { notes: `More words @ALP-1 @ALP-1 @ALP-2` });
    expect(mentioned(first.id, ctx)).toHaveLength(1);
    expect(mentioned(second.id, ctx)).toHaveLength(1);

    updateTask(ctx, source.id, { notes: `Only @ALP-2 now` });
    expect(mentioned(first.id, ctx)).toHaveLength(0);
    updateTask(ctx, source.id, { notes: `Back @ALP-1 and @ALP-2` });
    expect(mentioned(first.id, ctx)).toHaveLength(1);

    const comment = createComment(ctx, source.id, "Comment @ALP-1");
    expect(comment.mentions.map((item) => item.id)).toEqual([first.id]);
    expect(mentioned(first.id, ctx)).toHaveLength(2);
    updateComment(ctx, comment.id, "Comment still @ALP-1");
    expect(mentioned(first.id, ctx)).toHaveLength(2);
    updateComment(ctx, comment.id, "Comment removes it");
    expect(mentioned(first.id, ctx)).toHaveLength(1);
    expect(
      getTask(ctx, source.id)
        ?.mentions?.map((item) => item.id)
        .sort(),
    ).toEqual([first.id, second.id].sort());

    const copy = duplicateTask(ctx, source.id).task;
    expect(copy.mentions?.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
    expect(mentioned(first.id, ctx)).toHaveLength(1);

    expect(
      getActivityFeed(ctx).entries.some((entry) => entry.events.some((e) => e.action === "task.mentioned")),
    ).toBe(false);
    expect(getAgentChanges(ctx).total).toBe(0);
    expect(getTask(ctx, first.id)?.agentChanged).toBe(false);
  });

  it("links at most 50 targets per text", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Many", key: "MAN" });
    const targets = Array.from({ length: 55 }, (_, i) =>
      createTask(ctx, { boardId: board.id, title: `T${i + 1}` }),
    );
    const source = createTask(ctx, { boardId: board.id, title: "Source" });
    const notes = targets.map((_, i) => `@MAN-${i + 1}`).join(" ");
    const updated = updateTask(ctx, source.id, { notes });
    expect(updated.mentions).toHaveLength(50);
    expect(updated.mentions?.[0]?.text).toBe("MAN-1");
    expect(updated.mentions?.[49]?.text).toBe("MAN-50");
  });

  it("keeps a target after a move and saves its old id again", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Web", key: "WEB" });
    const other = createBoard(ctx, { name: "Other", key: "OTH" });
    const target = createTask(ctx, { boardId: board.id, title: "Moved" });
    const source = createTask(ctx, { boardId: board.id, title: "Source", notes: "See @WEB-1" });
    expect(source.mentions?.[0]).toMatchObject({ text: "WEB-1", id: target.id, identifier: "WEB-1" });

    moveTask(ctx, target.id, { boardId: other.id });
    const moved = getTask(ctx, target.id);
    expect(moved?.identifier).toBe("OTH-1");
    const saved = updateTask(ctx, source.id, { notes: "See @WEB-1 again" });
    expect(saved.mentions?.[0]).toMatchObject({ text: "WEB-1", id: target.id, identifier: "OTH-1" });

    const replacement = createTask(ctx, { boardId: board.id, title: "Replacement" });
    ctx.db
      .update(schema.tasks)
      .set({ number: 1 })
      .where(and(eq(schema.tasks.id, replacement.id), eq(schema.tasks.boardId, board.id)))
      .run();
    expect(getTask(ctx, "WEB-1")?.id).toBe(replacement.id);
    const again = updateTask(ctx, source.id, { notes: "Still @WEB-1" });
    expect(again.mentions?.[0]).toMatchObject({ text: "WEB-1", id: target.id, identifier: "OTH-1" });
    expect(mentioned(target.id, ctx)).toHaveLength(1);
    expect(mentioned(replacement.id, ctx)).toHaveLength(0);
  });

  it("keeps a moved task's old identifier link after the text is cut and pasted", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Web", key: "WEB" });
    const other = createBoard(ctx, { name: "Ops", key: "OPS" });
    const target = createTask(ctx, { boardId: board.id, title: "Moved" });
    const source = createTask(ctx, { boardId: board.id, title: "Source", notes: "See @WEB-1" });
    moveTask(ctx, target.id, { boardId: other.id });

    updateTask(ctx, source.id, { notes: "Cut the line" });
    const pasted = updateTask(ctx, source.id, { notes: "See @WEB-1" });
    expect(pasted.mentions?.[0]).toMatchObject({
      text: "WEB-1",
      id: target.id,
      identifier: "OPS-1",
    });
  });

  it("caps mentioned-in entries at the limit and reports the full total", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Many", key: "MAN" });
    const target = createTask(ctx, { boardId: board.id, title: "Target" });
    for (let i = 0; i < 25; i++) {
      createTask(ctx, { boardId: board.id, title: `Source ${i}`, notes: "See @MAN-1" });
    }
    const limited = listMentionedIn(ctx, target.id, { limit: 20 });
    expect(limited).toHaveLength(20);
    expect(limited[0]?.task.title).toBe("Source 24");
    expect(countMentionedIn(ctx, target.id)).toBe(25);
  });

  it("hides removed mention entries and shows them again when restored", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = createTestCtx({ now: () => now });
    const board = createBoard(ctx, { name: "Old", key: "OLD" });
    const target = createTask(ctx, { boardId: board.id, title: "Target" });
    const source = createTask(ctx, { boardId: board.id, title: "Source", notes: "See @OLD-1" });
    expect(mentioned(target.id, ctx)).toHaveLength(1);

    now = new Date("2026-12-22T12:00:00.000Z");
    updateTask(ctx, source.id, { notes: "Removed" });
    expect(mentioned(target.id, ctx)).toHaveLength(0);
    updateTask(ctx, source.id, { notes: "Restored @OLD-1" });
    expect(mentioned(target.id, ctx)).toHaveLength(1);
  });

  it("keeps entries through trash and restore and flags deleted sources", () => {
    const ctx = createTestCtx({ actor: "alex" });
    const board = createBoard(ctx, { name: "Trash", key: "TRS" });
    const target = createTask(ctx, { boardId: board.id, title: "Target" });
    const source = createTask(ctx, { boardId: board.id, title: "Source", notes: "See @TRS-1" });
    const comment = createComment(ctx, source.id, "Also @TRS-1");
    expect(mentioned(target.id, ctx)).toHaveLength(2);

    deleteTask(ctx, target.id);
    expect(getTask(ctx, source.id)?.mentions?.[0]?.deleted).toBe(true);
    restoreTask(ctx, target.id);
    expect(getTask(ctx, source.id)?.mentions?.[0]?.deleted).toBe(false);

    deleteComment(ctx, comment.id);
    let entries = mentioned(target.id, ctx);
    expect(entries).toHaveLength(1);
    restoreComment(ctx, comment.id);
    entries = mentioned(target.id, ctx);
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.details?.commentId === comment.id)?.details?.sourceDeleted).toBe(
      false,
    );

    deleteTask(ctx, source.id);
    entries = mentioned(target.id, ctx);
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.details?.sourceDeleted === true)).toBe(true);
    restoreTask(ctx, source.id);
    entries = mentioned(target.id, ctx);
    expect(entries.every((entry) => entry.details?.sourceDeleted === false)).toBe(true);
  });
});
