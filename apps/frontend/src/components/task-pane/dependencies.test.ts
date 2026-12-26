import type { Task } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { filterDependencyCandidates, pickableDependencies } from "./dependencies";

function task(
  id: string,
  overrides: Partial<Task> & { dependsOnIds?: string[]; boardId?: string; parentId?: string | null } = {},
): Task {
  const { dependsOnIds = [], parentId = null, ...rest } = overrides;
  return {
    id,
    identifier: `WEB-${id.replace(/\D/g, "") || "1"}`,
    title: `Task ${id}`,
    status: "open",
    boardId: "b1",
    stageId: null,
    parentTaskId: parentId,
    labels: [],
    progress: { done: 0, total: 0 },
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    dependsOn: dependsOnIds.map((depId) => ({
      id: depId,
      identifier: `WEB-${depId}`,
      title: null,
      status: "open" as const,
      stageId: null,
    })),
    requiredBy: [],
    openDependencies: dependsOnIds.length,
    ...rest,
  } as unknown as Task;
}

describe("dependency picker", () => {
  it("keeps open tasks of the same board, recent first, and leaves out chosen ones", () => {
    const self = task("1", { dependsOnIds: ["2"], updatedAt: "2026-01-01T00:00:00.000Z" });
    const chosen = task("2", { updatedAt: "2026-01-05T00:00:00.000Z" });
    const recent = task("3", { updatedAt: "2026-01-04T00:00:00.000Z" });
    const older = task("4", { updatedAt: "2026-01-02T00:00:00.000Z" });
    const done = task("5", { status: "done", updatedAt: "2026-01-09T00:00:00.000Z" });
    const otherBoard = task("6", { boardId: "b2" });
    const picked = pickableDependencies(self, [self, chosen, recent, older, done, otherBoard]);
    expect(picked.map((t) => t.id)).toEqual(["3", "4"]);
  });

  it("excludes ancestors and descendants", () => {
    const parent = task("1", { parentId: null });
    const self = task("2", { parentId: "1" });
    const child = task("3", { parentId: "2" });
    const grandchild = task("4", { parentId: "3" });
    const sibling = task("5", { parentId: "1" });
    const picked = pickableDependencies(self, [parent, self, child, grandchild, sibling]);
    expect(picked.map((t) => t.id)).toEqual(["5"]);
  });

  it("excludes tasks that would close a circle", () => {
    const self = task("1");
    // Building on 2 waits for self, so self must not wait for 3.
    const direct = task("2", { dependsOnIds: ["1"] });
    const indirect = task("3", { dependsOnIds: ["2"] });
    const free = task("4");
    const picked = pickableDependencies(self, [self, direct, indirect, free]);
    expect(picked.map((t) => t.id)).toEqual(["4"]);
  });

  it("filters by identifier or title", () => {
    const a = task("1", { identifier: "WEB-12", title: "Design the header" });
    const b = task("2", { identifier: "WEB-3", title: "Ship release" });
    expect(filterDependencyCandidates([a, b], "web-3").map((t) => t.id)).toEqual(["2"]);
    expect(filterDependencyCandidates([a, b], "design").map((t) => t.id)).toEqual(["1"]);
    expect(filterDependencyCandidates([a, b], "  ").map((t) => t.id)).toEqual(["1", "2"]);
  });
});
