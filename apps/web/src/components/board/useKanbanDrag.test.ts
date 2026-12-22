import { expect, it } from "vitest";
import { dropNeighbour } from "./useKanbanDrag";

it("places a drop next to the nearest card that is still in the column", () => {
  const drop = (list: string[], still: string[]) => dropNeighbour(list, "me", (id) => still.includes(id));
  expect(drop(["a", "b", "me", "c"], ["a", "b", "c"])).toEqual({ afterId: "b", beforeId: null });
  // "b" was moved away or deleted during the drag.
  expect(drop(["a", "b", "me", "c"], ["a", "c"])).toEqual({ afterId: "a", beforeId: null });
  expect(drop(["b", "me", "x", "c"], ["c"])).toEqual({ afterId: null, beforeId: "c" });
  expect(drop(["b", "me"], [])).toEqual({ afterId: null, beforeId: null });
});
