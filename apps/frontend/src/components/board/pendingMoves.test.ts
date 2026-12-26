import type { BoardCards } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { applyMove } from "./pendingMoves";

const board = (columns: Record<string, string[]>) =>
  ({
    boardId: "b",
    columns: Object.entries(columns).map(([stageId, ids]) => ({
      stageId,
      count: ids.length,
      tasks: ids.map((id) => ({ id, stageId })),
    })),
  }) as unknown as BoardCards;
const ids = (cards: BoardCards) => cards.columns.map((col) => col.tasks.map((t) => t.id));
const move = (taskId: string, stageId: string, afterId: string | null, beforeId: string | null = null) => ({
  taskId,
  stageId,
  afterId,
  beforeId,
});

describe("applyMove", () => {
  it("moves a card next to its neighbour and updates the counts", () => {
    const cards = applyMove(board({ todo: ["a", "b"], doing: ["x", "y"] }), move("a", "doing", "x"));
    expect(ids(cards)).toEqual([["b"], ["x", "a", "y"]]);
    expect(cards.columns.map((col) => col.count)).toEqual([1, 3]);
    expect(cards.columns[1]?.tasks[1]?.stageId).toBe("doing");
  });

  it("reorders inside a column in both directions", () => {
    const cards = board({ todo: ["a", "b", "c"] });
    expect(ids(applyMove(cards, move("a", "todo", "c")))).toEqual([["b", "c", "a"]]);
    expect(ids(applyMove(cards, move("c", "todo", null, "a")))).toEqual([["c", "a", "b"]]);
  });

  it("puts a card into an empty column", () => {
    expect(ids(applyMove(board({ todo: ["a"], doing: [] }), move("a", "doing", null)))).toEqual([[], ["a"]]);
  });

  it("returns the same cards once they already show the move, or can't", () => {
    const cards = board({ todo: ["b"], doing: ["x", "a"] });
    expect(applyMove(cards, move("a", "doing", "x"))).toBe(cards);
    expect(applyMove(cards, move("a", "doing", "gone"))).toBe(cards);
    expect(applyMove(cards, move("gone", "doing", "x"))).toBe(cards);
  });
});
