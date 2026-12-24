import type { BoardListResult } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { optimisticReorderBoards, optimisticSetBoardStar, reorderBoardIds } from "./boards";

const board = (id: string, starred = false, archivedAt: string | null = null) =>
  ({ id, starred, archivedAt }) as unknown as BoardListResult[number];

const ids = (boards: BoardListResult | undefined) => boards?.map((item) => item.id);

describe("board reordering", () => {
  it("builds the full visible order and allows drops across starred and unstarred boards", () => {
    const boards = [board("a", true), board("b", true), board("c")];
    expect(reorderBoardIds(boards, "a", "b")).toEqual(["b", "a", "c"]);
    expect(reorderBoardIds(boards, "a", "c")).toEqual(["b", "c", "a"]);
    expect(reorderBoardIds(boards, "a", "a")).toBeNull();
    expect(reorderBoardIds(boards, "a", null)).toBeNull();
    expect(reorderBoardIds(boards, "a", "missing")).toBeNull();
  });

  it("shows the requested order at once without changing the old list", () => {
    const boards = [board("a", true), board("b"), board("c")];
    const after = optimisticReorderBoards(boards, ["b", "c", "a"]);
    expect(after?.map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(boards.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(optimisticReorderBoards(undefined, ["a"])).toBeUndefined();
  });
});

describe("board starring", () => {
  it("moves a newly starred board to the top when none is starred", () => {
    const boards = [board("a"), board("b", false), board("c")];
    const after = optimisticSetBoardStar(boards, "c", true);
    expect(ids(after)).toEqual(["c", "a", "b"]);
    expect(after?.find((item) => item.id === "c")?.starred).toBe(true);
    expect(ids(boards)).toEqual(["a", "b", "c"]);
  });

  it("moves a newly starred board after the last starred board", () => {
    const boards = [board("a", true), board("b"), board("c", true), board("d")];
    const after = optimisticSetBoardStar(boards, "b", true);
    expect(ids(after)).toEqual(["a", "c", "b", "d"]);
    expect(after?.find((item) => item.id === "b")?.starred).toBe(true);
  });

  it("keeps a board's place when unstarred", () => {
    const boards = [board("a"), board("b", true), board("c")];
    const after = optimisticSetBoardStar(boards, "b", false);
    expect(ids(after)).toEqual(["a", "b", "c"]);
    expect(after?.find((item) => item.id === "b")?.starred).toBe(false);
  });

  it("keeps the place of a board that is already starred", () => {
    const boards = [board("a"), board("b", true), board("c")];
    const after = optimisticSetBoardStar(boards, "b", true);
    expect(ids(after)).toEqual(["a", "b", "c"]);
  });

  it("only sets the star on an archived board without moving it", () => {
    const boards = [board("a"), board("b", false, "2026-01-01T00:00:00.000Z"), board("c")];
    const after = optimisticSetBoardStar(boards, "b", true);
    expect(ids(after)).toEqual(["a", "b", "c"]);
    expect(after?.find((item) => item.id === "b")?.starred).toBe(true);
  });

  it("lets a moved board be reordered anywhere afterwards", () => {
    const boards = [board("a"), board("b"), board("c")];
    const starred = optimisticSetBoardStar(boards, "c", true);
    expect(ids(starred)).toEqual(["c", "a", "b"]);
    expect(ids(optimisticReorderBoards(starred, ["a", "b", "c"]))).toEqual(["a", "b", "c"]);
  });

  it("returns the cache unchanged when there is none or the board is missing", () => {
    expect(optimisticSetBoardStar(undefined, "a", true)).toBeUndefined();
    const boards = [board("a"), board("b")];
    expect(optimisticSetBoardStar(boards, "missing", true)).toBe(boards);
  });
});
