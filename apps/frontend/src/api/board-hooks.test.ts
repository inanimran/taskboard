import { describe, expect, it } from "vitest";
import { boardActionInvalidation } from "./board-hooks";

describe("board action invalidation", () => {
  it("refreshes settings and board lists for a default-board change without touching task views", () => {
    expect(boardActionInvalidation("setDefault")).toEqual({
      taskViews: false,
      settings: true,
      boards: true,
      boardDetails: true,
      trash: false,
    });
  });
});
