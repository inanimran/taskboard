import { describe, expect, it } from "vitest";
import { nearestColumn } from "./kanbanIds";

describe("nearestColumn", () => {
  const columns = [
    ["stage:a", { left: 0, right: 100 }],
    ["stage:b", { left: 110, right: 210 }],
  ] as const;

  it("picks the column at x, and the closest one in a gap or outside the board", () => {
    expect(nearestColumn(100, columns)).toBe("stage:a");
    expect(nearestColumn(104, columns)).toBe("stage:a");
    expect(nearestColumn(106, columns)).toBe("stage:b");
    expect(nearestColumn(-50, columns)).toBe("stage:a");
    expect(nearestColumn(900, columns)).toBe("stage:b");
    expect(nearestColumn(50, [])).toBeNull();
  });
});
