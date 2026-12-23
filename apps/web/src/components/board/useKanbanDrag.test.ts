import { expect, it } from "vitest";
import { type CardPlace, dropNeighbour, type PlaceNeighbour, restorePlace } from "./useKanbanDrag";

it("places a drop next to the nearest card that is still in the column", () => {
  const drop = (list: string[], still: string[]) => dropNeighbour(list, "me", (id) => still.includes(id));
  expect(drop(["a", "b", "me", "c"], ["a", "b", "c"])).toEqual({ afterId: "b", beforeId: null });
  // "b" was moved away or deleted during the drag.
  expect(drop(["a", "b", "me", "c"], ["a", "c"])).toEqual({ afterId: "a", beforeId: null });
  expect(drop(["b", "me", "x", "c"], ["c"])).toEqual({ afterId: null, beforeId: "c" });
  expect(drop(["b", "me"], [])).toEqual({ afterId: null, beforeId: null });
});

it("moves a card back between the same neighbours, else to its old position", () => {
  const before: CardPlace = {
    boardId: "board-1",
    stageId: "stage-b",
    position: 2000,
    afterId: "a",
    beforeId: "c",
  };
  const neighbour = (stageId: string | null, extra: Partial<PlaceNeighbour> = {}): PlaceNeighbour => ({
    boardId: "board-1",
    stageId,
    status: "open",
    ...extra,
  });
  expect(restorePlace(before, () => neighbour("stage-b"))).toEqual({ stageId: "stage-b", afterId: "a" });
  // The neighbour after it is gone, so it goes back to its old number.
  expect(restorePlace(before, (id) => (id === "a" ? neighbour("stage-b") : undefined))).toEqual({
    stageId: "stage-b",
    position: 2000,
  });
  // A neighbour moved to another stage, board or out of open counts as gone.
  expect(restorePlace(before, () => neighbour("stage-c"))).toEqual({ stageId: "stage-b", position: 2000 });
  expect(restorePlace(before, () => neighbour("stage-b", { status: "done" }))).toEqual({
    stageId: "stage-b",
    position: 2000,
  });
  expect(restorePlace(before, () => neighbour("stage-b", { boardId: "board-2" }))).toEqual({
    stageId: "stage-b",
    position: 2000,
  });
  // At the top of a stage, the card after it is the neighbour that holds its place.
  expect(restorePlace({ ...before, afterId: null }, () => neighbour("stage-b"))).toEqual({
    stageId: "stage-b",
    beforeId: "c",
  });
});
