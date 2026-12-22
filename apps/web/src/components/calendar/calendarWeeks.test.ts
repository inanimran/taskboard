import { describe, expect, it } from "vitest";
import {
  addMonthsToDay,
  buildFiveWeekGrid,
  startOfWeek,
  stepMonthStart,
  stepWeekStart,
} from "./calendarWeeks";

describe("calendar week range", () => {
  it("starts weeks on Monday and builds five full weeks", () => {
    expect(startOfWeek("2026-12-22")).toBe("2026-12-21");
    expect(startOfWeek("2026-12-27")).toBe("2026-12-21");
    expect(startOfWeek("2026-12-28")).toBe("2026-12-28");
    const grid = buildFiveWeekGrid("2026-12-22");
    expect(grid.from).toBe("2026-12-21");
    expect(grid.to).toBe("2027-01-24");
    expect(grid.weeks).toHaveLength(5);
    expect(grid.weeks.every((week) => week.length === 7)).toBe(true);
    expect(grid.weeks[4]?.[6]).toBe("2027-01-24");
  });

  it("steps by week and by month, clamping month ends", () => {
    expect(stepWeekStart("2026-12-21", 1)).toBe("2026-12-28");
    expect(stepWeekStart("2026-12-21", -1)).toBe("2026-12-14");
    expect(addMonthsToDay("2027-01-31", 1)).toBe("2027-02-28");
    expect(stepMonthStart("2026-12-21", 1)).toBe("2027-01-18");
  });
});
