import type { Task } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { buildListRows } from "./listRows";

const task = (id: string, fields: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    parentTaskId: null,
    progress: { done: 0, total: 0 },
    dependsOn: [],
    requiredBy: [],
    openDependencies: 0,
    ...fields,
  }) as Task;

describe("buildListRows", () => {
  it("nests loaded subtasks under open parents at any depth", () => {
    const child = task("c1", { parentTaskId: "p" });
    const last = task("c2", { parentTaskId: "p" });
    const grand = task("g1", { parentTaskId: "c1" });
    const subtasks = new Map<string, Task[]>([
      ["p", [child, last]],
      ["c1", [grand]],
    ]);
    const rows = buildListRows({
      tasks: [task("p", { progress: { done: 0, total: 3 } })],
      subtasksOf: (id) => subtasks.get(id),
      expandedIds: new Set(["p", "c1"]),
    });
    expect(rows.map((row) => [row.task.id, row.depth, row.isLast, row.above])).toEqual([
      ["p", 0, true, []],
      ["c1", 1, false, []],
      ["g1", 2, true, [true]],
      ["c2", 1, true, []],
    ]);
    expect(rows[0]?.expanded).toBe(true);
    expect(rows[1]?.hasChildren).toBe(true);
    expect(rows[2]?.hasChildren).toBe(false);
  });

  it("keeps non-matching subtasks when the main task matches, hides them otherwise", () => {
    const root = task("p");
    const keep = task("a", { parentTaskId: "p" });
    const skip = task("b", { parentTaskId: "p" });
    const subtasks = new Map([["p", [keep, skip]]]);
    const onlyA = (t: Task) => (t.id === "a" || t.id === "p" ? "direct" : null);
    const shown = (filter: (t: Task) => "direct" | null, rootTask = root) =>
      buildListRows({
        tasks: [rootTask],
        subtasksOf: (id) => subtasks.get(id),
        expandedIds: new Set(["p"]),
        filter,
      }).map((row) => row.task.id);
    expect(shown(onlyA)).toEqual(["p", "a", "b"]);
    expect(shown(onlyA, task("p", { id: "other" }))).toEqual(["other"]);
    const onlyAForOther = (t: Task) => (t.id === "a" ? "direct" : null);
    const rows = buildListRows({
      tasks: [task("other")],
      subtasksOf: () => [keep, skip],
      expandedIds: new Set(["other"]),
      filter: onlyAForOther,
    });
    expect(rows.map((row) => row.task.id)).toEqual(["other", "a"]);
  });

  it("keeps closing rows for the animation and marks newly opened ones", () => {
    const subtasks = new Map([["p", [task("c", { parentTaskId: "p" })]]]);
    const rows = buildListRows({
      tasks: [task("p")],
      subtasksOf: (id) => subtasks.get(id),
      expandedIds: new Set(["p"]),
      closingIds: new Set(["p"]),
      openingIds: new Set(["p"]),
    });
    expect(rows.map((row) => [row.task.id, row.closing, row.animateIn])).toEqual([
      ["p", false, false],
      ["c", true, true],
    ]);
  });
});
