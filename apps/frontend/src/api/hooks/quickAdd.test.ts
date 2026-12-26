import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { queryKeys } from "../keys";
import { cachedFirstStageId } from "./quickAdd";

describe("cachedFirstStageId", () => {
  it("knows the first stage of a board whose cards were never opened", () => {
    const qc = new QueryClient();
    qc.setQueryData(queryKeys.stages("b1"), [{ id: "todo" }, { id: "doing" }]);
    expect(cachedFirstStageId(qc, "b1")).toBe("todo");
    expect(cachedFirstStageId(qc, "b2")).toBeNull();
  });
});
