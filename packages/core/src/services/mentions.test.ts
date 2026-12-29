import * as schema from "@taskboard/database/schema";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  countMentionedIn,
  createBoard,
  createComment,
  createTask,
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
import { createTestCtx } from "../testing";

async function mentioned(targetId: string, ctx: Awaited<ReturnType<typeof createTestCtx>>) {
  return (await listActivity(ctx, { taskId: targetId, limit: 50 })).filter(
    (entry) => entry.action === "task.mentioned",
  );
}

describe("task mentions", () => {
  it("keeps one entry per text and target through autosaves", async () => {
    const ctx = await createTestCtx({ actor: "alex" });
    const board = await createBoard(ctx, { name: "Alpha", key: "ALP" });
    const first = await createTask(ctx, { boardId: board.id, title: "First" });
    const second = await createTask(ctx, { boardId: board.id, title: "Second" });
    const source = await createTask(ctx, {
      boardId: board.id,
      title: "Source",
      notes: `See @ALP-1 and @ALP-1 and @ALP-2`,
    });
    expect(source.mentions?.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
    expect(await mentioned(first.id, ctx)).toHaveLength(1);
    expect(await mentioned(second.id, ctx)).toHaveLength(1);

    await updateTask(ctx, source.id, { notes: `More words @ALP-1 @ALP-1 @ALP-2` });
    expect(await mentioned(first.id, ctx)).toHaveLength(1);
    expect(await mentioned(second.id, ctx)).toHaveLength(1);

    await updateTask(ctx, source.id, { notes: `Only @ALP-2 now` });
    expect(await mentioned(first.id, ctx)).toHaveLength(0);
    await updateTask(ctx, source.id, { notes: `Back @ALP-1 and @ALP-2` });
    expect(await mentioned(first.id, ctx)).toHaveLength(1);

    const comment = await createComment(ctx, source.id, "Comment @ALP-1");
    expect(comment.mentions.map((item) => item.id)).toEqual([first.id]);
    expect(await mentioned(first.id, ctx)).toHaveLength(2);
    await updateComment(ctx, comment.id, "Comment still @ALP-1");
    expect(await mentioned(first.id, ctx)).toHaveLength(2);
    await updateComment(ctx, comment.id, "Comment removes it");
    expect(await mentioned(first.id, ctx)).toHaveLength(1);
    expect((await getTask(ctx, source.id))?.mentions?.map((item) => item.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );

    const copy = (await duplicateTask(ctx, source.id)).task;
    expect(copy.mentions?.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
    expect(await mentioned(first.id, ctx)).toHaveLength(1);

    expect(
      (await getActivityFeed(ctx)).entries.some((entry) =>
        entry.events.some((e) => e.action === "task.mentioned"),
      ),
    ).toBe(false);
    expect((await getAgentChanges(ctx)).total).toBe(0);
    expect((await getTask(ctx, first.id))?.agentChanged).toBe(false);
  });

  it("links at most 50 targets per text", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Many", key: "MAN" });
    const targets: Awaited<ReturnType<typeof createTask>>[] = [];
    for (let i = 0; i < 55; i++) {
      targets.push(await createTask(ctx, { boardId: board.id, title: `T${i + 1}` }));
    }
    const source = await createTask(ctx, { boardId: board.id, title: "Source" });
    const notes = targets.map((_, i) => `@MAN-${i + 1}`).join(" ");
    const updated = await updateTask(ctx, source.id, { notes });
    expect(updated.mentions).toHaveLength(50);
    expect(updated.mentions?.[0]?.text).toBe("MAN-1");
    expect(updated.mentions?.[49]?.text).toBe("MAN-50");
  });

  it("keeps a target after a move and saves its old id again", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Web", key: "WEB" });
    const other = await createBoard(ctx, { name: "Other", key: "OTH" });
    const target = await createTask(ctx, { boardId: board.id, title: "Moved" });
    const source = await createTask(ctx, { boardId: board.id, title: "Source", notes: "See @WEB-1" });
    expect(source.mentions?.[0]).toMatchObject({ text: "WEB-1", id: target.id, identifier: "WEB-1" });

    await moveTask(ctx, target.id, { boardId: other.id });
    const moved = await getTask(ctx, target.id);
    expect(moved?.identifier).toBe("OTH-1");
    const saved = await updateTask(ctx, source.id, { notes: "See @WEB-1 again" });
    expect(saved.mentions?.[0]).toMatchObject({ text: "WEB-1", id: target.id, identifier: "OTH-1" });

    const replacement = await createTask(ctx, { boardId: board.id, title: "Replacement" });
    await ctx.ws
      .update(schema.tasks)
      .set({ number: 1 })
      .where(and(eq(schema.tasks.id, replacement.id), eq(schema.tasks.boardId, board.id)));
    expect((await getTask(ctx, "WEB-1"))?.id).toBe(replacement.id);
    const again = await updateTask(ctx, source.id, { notes: "Still @WEB-1" });
    expect(again.mentions?.[0]).toMatchObject({ text: "WEB-1", id: target.id, identifier: "OTH-1" });
    expect(await mentioned(target.id, ctx)).toHaveLength(1);
    expect(await mentioned(replacement.id, ctx)).toHaveLength(0);
  });

  it("keeps a moved task's old identifier link after the text is cut and pasted", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Web", key: "WEB" });
    const other = await createBoard(ctx, { name: "Ops", key: "OPS" });
    const target = await createTask(ctx, { boardId: board.id, title: "Moved" });
    const source = await createTask(ctx, { boardId: board.id, title: "Source", notes: "See @WEB-1" });
    await moveTask(ctx, target.id, { boardId: other.id });

    await updateTask(ctx, source.id, { notes: "Cut the line" });
    const pasted = await updateTask(ctx, source.id, { notes: "See @WEB-1" });
    expect(pasted.mentions?.[0]).toMatchObject({
      text: "WEB-1",
      id: target.id,
      identifier: "OPS-1",
    });
  });

  it("caps mentioned-in entries at the limit and reports the full total", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Many", key: "MAN" });
    const target = await createTask(ctx, { boardId: board.id, title: "Target" });
    for (let i = 0; i < 25; i++) {
      await createTask(ctx, { boardId: board.id, title: `Source ${i}`, notes: "See @MAN-1" });
    }
    const limited = await listMentionedIn(ctx, target.id, { limit: 20 });
    expect(limited).toHaveLength(20);
    expect(limited[0]?.task.title).toBe("Source 24");
    expect(await countMentionedIn(ctx, target.id)).toBe(25);
  });

  it("keeps entries through trash and restore and flags deleted sources", async () => {
    const ctx = await createTestCtx({ actor: "alex" });
    const board = await createBoard(ctx, { name: "Trash", key: "TRS" });
    const target = await createTask(ctx, { boardId: board.id, title: "Target" });
    const source = await createTask(ctx, { boardId: board.id, title: "Source", notes: "See @TRS-1" });
    const comment = await createComment(ctx, source.id, "Also @TRS-1");
    expect(await mentioned(target.id, ctx)).toHaveLength(2);

    await deleteTask(ctx, target.id);
    expect((await getTask(ctx, source.id))?.mentions?.[0]?.deleted).toBe(true);
    await restoreTask(ctx, target.id);
    expect((await getTask(ctx, source.id))?.mentions?.[0]?.deleted).toBe(false);

    await deleteComment(ctx, comment.id);
    let entries = await mentioned(target.id, ctx);
    expect(entries).toHaveLength(1);
    await restoreComment(ctx, comment.id);
    entries = await mentioned(target.id, ctx);
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.details?.commentId === comment.id)?.details?.sourceDeleted).toBe(
      false,
    );

    await deleteTask(ctx, source.id);
    entries = await mentioned(target.id, ctx);
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.details?.sourceDeleted === true)).toBe(true);
    await restoreTask(ctx, source.id);
    entries = await mentioned(target.id, ctx);
    expect(entries.every((entry) => entry.details?.sourceDeleted === false)).toBe(true);
  });

  it("copies description mentions in created_at and seq order", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Order", key: "ORD" });
    const t1 = await createTask(ctx, { boardId: board.id, title: "One" });
    const t2 = await createTask(ctx, { boardId: board.id, title: "Two" });
    const t3 = await createTask(ctx, { boardId: board.id, title: "Three" });
    const source = await createTask(ctx, {
      boardId: board.id,
      title: "Source",
      notes: "See @ORD-1 and @ORD-2 and @ORD-3",
    });
    expect(t1.id).toBeTruthy();
    expect(t2.id).toBeTruthy();
    expect(t3.id).toBeTruthy();
    const setCreatedAt = async (text: string, at: string) => {
      await ctx.ws
        .update(schema.taskMentions)
        .set({ createdAt: at })
        .where(and(eq(schema.taskMentions.sourceTaskId, source.id), eq(schema.taskMentions.text, text)));
    };
    await setCreatedAt("ORD-1", "2026-01-01T00:00:03.000Z");
    await setCreatedAt("ORD-2", "2026-01-01T00:00:01.000Z");
    await setCreatedAt("ORD-3", "2026-01-01T00:00:02.000Z");
    const copy = await duplicateTask(ctx, source.id);
    expect(copy.task.mentions?.map((item) => item.text)).toEqual(["ORD-2", "ORD-3", "ORD-1"]);
  });
});
