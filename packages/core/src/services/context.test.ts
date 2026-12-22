import { describe, expect, it, vi } from "vitest";
import {
  type ChangeEvent,
  createBoard,
  createTask,
  createTestCtx,
  listBoards,
  tx,
  updateBoard,
} from "../index";

describe("context transactions and change events", () => {
  it("delivers queued change events only after the outermost commit", () => {
    const events: ChangeEvent[] = [];
    const ctx = createTestCtx({ onChange: (event) => events.push(event) });
    const board = createBoard(ctx, { name: "Events" });
    expect(events.map((e) => `${e.entity}.${e.action}`)).toEqual([
      "board.created",
      "stage.created",
      "stage.created",
      "stage.created",
    ]);
    expect(events[0]?.boardId).toBe(board.id);

    events.length = 0;
    tx(ctx, () => {
      createTask(ctx, { boardId: board.id, title: "Inside" });
      updateBoard(ctx, board.id, { description: "Nested" });
      expect(events).toEqual([]);
    });
    expect(events.map((e) => `${e.entity}.${e.action}`)).toEqual(["task.created", "board.updated"]);
  });

  it("rolls back nested writes and drops queued events when a transaction throws", () => {
    const events: ChangeEvent[] = [];
    const ctx = createTestCtx({ onChange: (event) => events.push(event) });
    const board = createBoard(ctx, { name: "Rollback" });
    events.length = 0;

    expect(() =>
      tx(ctx, () => {
        createTask(ctx, { boardId: board.id, title: "Gone" });
        updateBoard(ctx, board.id, { description: "Never saved" });
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(events).toEqual([]);
    expect(listBoards(ctx)[0]?.description).toBeNull();
    const next = createTask(ctx, { boardId: board.id, title: "Kept" });
    expect(next.identifier).toBe("ROL-1");
  });

  it("keeps committed writes succeeding when an onChange listener throws", () => {
    const events: ChangeEvent[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ctx = createTestCtx({
        onChange: (event) => {
          events.push(event);
          throw new Error("listener boom");
        },
      });
      const board = createBoard(ctx, { name: "Resilient" });
      const task = createTask(ctx, { boardId: board.id, title: "Still saved" });
      expect(task.title).toBe("Still saved");
      expect(listBoards(ctx).map((b) => b.id)).toEqual([board.id]);
      expect(events.map((e) => `${e.entity}.${e.action}`)).toContain("task.created");
    } finally {
      spy.mockRestore();
    }
  });
});
