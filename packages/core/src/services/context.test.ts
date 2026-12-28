import { describe, expect, it, vi } from "vitest";
import { type ChangeEvent, createBoard, createTask, listBoards, tx, updateBoard } from "../index";
import { createTestCtx } from "../testing";

describe("context transactions and change events", () => {
  it("delivers queued change events only after the outermost commit", async () => {
    const events: ChangeEvent[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const board = await createBoard(ctx, { name: "Events" });
    expect(events.map((e) => `${e.entity}.${e.action}`)).toEqual([
      "board.created",
      "stage.created",
      "stage.created",
      "stage.created",
    ]);
    expect(events[0]?.boardId).toBe(board.id);

    events.length = 0;
    await tx(ctx, async (ctx) => {
      await createTask(ctx, { boardId: board.id, title: "Inside" });
      await updateBoard(ctx, board.id, { description: "Nested" });
      expect(events).toEqual([]);
    });
    expect(events.map((e) => `${e.entity}.${e.action}`)).toEqual(["task.created", "board.updated"]);
  });

  it("rolls back nested writes and drops queued events when a transaction throws", async () => {
    const events: ChangeEvent[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const board = await createBoard(ctx, { name: "Rollback" });
    events.length = 0;

    await expect(
      tx(ctx, async (ctx) => {
        await createTask(ctx, { boardId: board.id, title: "Gone" });
        await updateBoard(ctx, board.id, { description: "Never saved" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(events).toEqual([]);
    expect((await listBoards(ctx))[0]?.description).toBeNull();
    const next = await createTask(ctx, { boardId: board.id, title: "Kept" });
    expect(next.identifier).toBe("ROL-1");
  });

  it("keeps committed writes succeeding when an onChange listener throws", async () => {
    const events: ChangeEvent[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ctx = await createTestCtx({
        onChange: (event) => {
          events.push(event);
          throw new Error("listener boom");
        },
      });
      const board = await createBoard(ctx, { name: "Resilient" });
      const task = await createTask(ctx, { boardId: board.id, title: "Still saved" });
      expect(task.title).toBe("Still saved");
      expect((await listBoards(ctx)).map((b) => b.id)).toEqual([board.id]);
      expect(events.map((e) => `${e.entity}.${e.action}`)).toContain("task.created");
    } finally {
      spy.mockRestore();
    }
  });
});
