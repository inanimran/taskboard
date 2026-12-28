import { describe, expect, it } from "vitest";
import { reminderAllDayHint } from "./reminder";

describe("reminder all-day hint", () => {
  it("names the shared zone only when it differs from the viewer's own zone", () => {
    expect(reminderAllDayHint("24h", "Europe/Berlin", "Europe/Berlin")).toBe(
      "Counts from 09:00 for all-day tasks",
    );
    expect(reminderAllDayHint("24h", "Europe/Berlin", "Asia/Karachi")).toBe(
      "Counts from 09:00 in Asia/Karachi for all-day tasks",
    );
    expect(reminderAllDayHint("12h", "UTC", "Asia/Karachi")).toBe(
      "Counts from 9:00 AM in Asia/Karachi for all-day tasks",
    );
  });
});
