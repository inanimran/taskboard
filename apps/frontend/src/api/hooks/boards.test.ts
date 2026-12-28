import type { BoardListResult } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { optimisticReorderBoards, optimisticSetBoardStar, reorderBoardIds } from "./boards";

const board = (id: string, starred = false, position = 1000, archivedAt: string | null = null) =>
  ({
    id,
    starred,
    position,
    createdAt: `2026-01-01T00:00:0${position / 1000}.000Z`,
    archivedAt,
  }) as unknown as BoardListResult[number];

const ids = (boards: BoardListResult | undefined) => boards?.map((item) => item.id);

describe("board reordering", () => {
  it("builds the full visible order and allows drops across starred and unstarred boards", () => {
    const boards = [board("a", true, 1000), board("b", true, 2000), board("c", false, 3000)];
    expect(reorderBoardIds(boards, "a", "b")).toEqual(["b", "a", "c"]);
    expect(reorderBoardIds(boards, "a", "c")).toEqual(["b", "c", "a"]);
    expect(reorderBoardIds(boards, "a", "a")).toBeNull();
    expect(reorderBoardIds(boards, "a", null)).toBeNull();
    expect(reorderBoardIds(boards, "a", "missing")).toBeNull();
  });

  it("shows the requested shared order with starred boards first, without changing the old list", () => {
    const boards = [board("a", true, 1000), board("b", false, 2000), board("c", false, 3000)];
    const after = optimisticReorderBoards(boards, ["b", "c", "a"]);
    expect(after?.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(boards.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(optimisticReorderBoards(undefined, ["a"])).toBeUndefined();

    const unstarred = [board("a", false, 1000), board("b", false, 2000), board("c", false, 3000)];
    expect(ids(optimisticReorderBoards(unstarred, ["c", "a", "b"]))).toEqual(["c", "a", "b"]);
  });
});

describe("board starring", () => {
  it("moves a newly starred board to the top when none is starred", () => {
    const boards = [board("a", false, 1000), board("b", false, 2000), board("c", false, 3000)];
    const after = optimisticSetBoardStar(boards, "c", true);
    expect(ids(after)).toEqual(["c", "a", "b"]);
    expect(after?.find((item) => item.id === "c")?.starred).toBe(true);
    expect(ids(boards)).toEqual(["a", "b", "c"]);
  });

  it("puts a newly starred board in its shared place within the starred group", () => {
    const boards = [
      board("a", true, 1000),
      board("b", false, 2000),
      board("c", true, 3000),
      board("d", false, 4000),
    ];
    const after = optimisticSetBoardStar(boards, "b", true);
    expect(ids(after)).toEqual(["a", "b", "c", "d"]);
    expect(after?.find((item) => item.id === "b")?.starred).toBe(true);
  });

  it("keeps a board's shared place when unstarred", () => {
    const boards = [board("a", false, 1000), board("b", true, 2000), board("c", false, 3000)];
    const after = optimisticSetBoardStar(boards, "b", false);
    expect(ids(after)).toEqual(["a", "b", "c"]);
    expect(after?.find((item) => item.id === "b")?.starred).toBe(false);
  });

  it("keeps the place of a board that is already starred", () => {
    const boards = [board("a", false, 1000), board("b", true, 2000), board("c", false, 3000)];
    const after = optimisticSetBoardStar(boards, "b", true);
    expect(ids(after)).toEqual(["a", "b", "c"]);
  });

  it("shows a starred archived board first too", () => {
    const boards = [
      board("a", false, 1000),
      board("b", false, 2000, "2026-01-01T00:00:00.000Z"),
      board("c", false, 3000),
    ];
    const after = optimisticSetBoardStar(boards, "b", true);
    expect(ids(after)).toEqual(["b", "a", "c"]);
    expect(after?.find((item) => item.id === "b")?.starred).toBe(true);
  });

  it("lets a moved starred board be reordered within its group afterwards", () => {
    const boards = [board("b", true, 2000), board("a", false, 1000), board("c", false, 3000)];
    const starred = optimisticSetBoardStar(boards, "b", true);
    expect(ids(starred)).toEqual(["b", "a", "c"]);
    expect(ids(optimisticReorderBoards(starred, ["c", "a", "b"]))).toEqual(["b", "c", "a"]);
  });

  it("returns the cache unchanged when there is none or the board is missing", () => {
    expect(optimisticSetBoardStar(undefined, "a", true)).toBeUndefined();
    const boards = [board("a", false, 1000), board("b", false, 2000)];
    expect(optimisticSetBoardStar(boards, "missing", true)).toBe(boards);
  });
});
