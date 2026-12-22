import { describe, expect, it } from "vitest";
import { groupHomeTasks } from "./homeRows";

type T = { id: string; parentTaskId: string | null };
const task = (id: string, parentTaskId: string | null = null): T => ({ id, parentTaskId });

describe("groupHomeTasks", () => {
  it("puts subtasks right under their parent, even when they came before it", () => {
    const child = task("child", "parent");
    const parent = task("parent");
    const other = task("other");
    const rows = groupHomeTasks([child, other, parent]);
    expect(rows.map((row) => [row.task.id, row.depth, row.isLast])).toEqual([
      ["other", 0, false],
      ["parent", 0, true],
      ["child", 1, true],
    ]);
  });

  it("nests at any depth and marks connecting lines", () => {
    const rows = groupHomeTasks([task("p"), task("a", "p"), task("b", "p"), task("g", "a"), task("h", "a")]);
    expect(rows.map((row) => [row.task.id, row.depth, row.above, row.isLast])).toEqual([
      ["p", 0, [], true],
      ["a", 1, [], false],
      ["g", 2, [true], false],
      ["h", 2, [true], true],
      ["b", 1, [], true],
    ]);
  });

  it("leaves a subtask whose parent is elsewhere in place, and skips collapsed children", () => {
    const rows = groupHomeTasks([task("lone", "missing"), task("other")]);
    expect(rows.map((row) => [row.task.id, row.depth])).toEqual([
      ["lone", 0],
      ["other", 0],
    ]);
    const collapsed = groupHomeTasks([task("p"), task("c", "p")], {
      collapsedIds: new Set(["p"]),
    });
    expect(collapsed.map((row) => row.task.id)).toEqual(["p"]);
    const closing = groupHomeTasks([task("p"), task("c", "p")], {
      collapsedIds: new Set(["p"]),
      closingIds: new Set(["p"]),
    });
    expect(closing.map((row) => [row.task.id, row.closing])).toEqual([
      ["p", false],
      ["c", true],
    ]);
  });
});
