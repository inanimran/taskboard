import { replaceEqualDeep, type UseQueryResult } from "@tanstack/react-query";
import type { BoardStage } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { combineStages, taskStagesOf } from "./taskStages";

const stage = (id: string, name: string, color: string | null = null) => ({ id, name, color }) as BoardStage;

describe("taskStagesOf", () => {
  it("gives each stage its place among the board's stages, its colour and its name", () => {
    expect(taskStagesOf([stage("a", "To do"), stage("b", "In progress", "#f00")])).toEqual({
      a: { index: 0, count: 2, color: null, name: "To do" },
      b: { index: 1, count: 2, color: "#f00", name: "In progress" },
    });
  });

  it("has nothing for an unknown stage or a board without stages", () => {
    expect(taskStagesOf([stage("a", "To do")]).b).toBeUndefined();
    expect(taskStagesOf([])).toEqual({});
  });
});

describe("combineStages", () => {
  const loaded = (...data: BoardStage[]) => ({ data, isError: false }) as UseQueryResult<BoardStage[]>;

  it("lets useQueries keep the stages that did not change as the same objects", () => {
    const before = combineStages([loaded(stage("a", "To do"), stage("b", "Doing"))]);
    const after = combineStages([loaded(stage("a", "To do"), stage("b", "Review"))]);
    // What useQueries does with every new result.
    const shared = replaceEqualDeep(before, after);
    expect(shared[0]?.byId.a).toBe(before[0]?.byId.a);
    expect(shared[0]?.byId.b?.name).toBe("Review");
  });

  it("stops loading when the stages could not be loaded", () => {
    const failed = { data: undefined, isError: true } as UseQueryResult<BoardStage[]>;
    const pending = { data: undefined, isError: false } as UseQueryResult<BoardStage[]>;
    expect(combineStages([failed, pending]).map(({ loading }) => loading)).toEqual([false, true]);
  });
});
