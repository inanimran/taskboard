import { describe, expect, it } from "vitest";
import { readDay } from "./DayPicker";

const TODAY = "2026-12-22";

describe("readDay", () => {
  it("reads text that is only a date", () => {
    expect(readDay("fri", TODAY)).toBe("2026-12-25");
    expect(readDay("tomorrow", TODAY)).toBe("2026-12-23");
    expect(readDay("28 dec", TODAY)).toBe("2026-12-28");
    expect(readDay("2027-01-04", TODAY)).toBe("2027-01-04");
  });

  it("refuses text that carries anything besides a date", () => {
    expect(readDay("fri !high", TODAY)).toBeNull();
    expect(readDay("fri 5pm", TODAY)).toBeNull();
    expect(readDay("fri notes", TODAY)).toBeNull();
  });
});
