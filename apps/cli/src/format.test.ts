import { describe, expect, it } from "vitest";
import { renderTable, truncate } from "./format";

describe("table formatting", () => {
  it("truncates with an ellipsis", () => {
    expect(truncate("abcdefgh", 5)).toBe("abcd…");
    expect(truncate("abc", 5)).toBe("abc");
    expect(truncate("abc", 0)).toBe("");
  });

  it("shrinks the flexible title column to fit the terminal width", () => {
    const table = renderTable(
      ["ID", "TITLE"],
      [
        ["WEB-1", "A very long task title that should not fit in a narrow terminal"],
        ["WEB-2", "Short"],
      ],
      { maxWidth: 30, flexColumn: 1 },
    );
    const lines = table.split("\n");
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(30);
    expect(lines[1]).toContain("A very long task title…");
  });
});
