import { describe, expect, it } from "vitest";
import { formatReminderOffset } from "./reminder";

describe("formatReminderOffset", () => {
  it("uses the reminder menu's words for the usual offsets", () => {
    expect(formatReminderOffset(0)).toBe("at the due time");
    expect(formatReminderOffset(15)).toBe("15 min before");
    expect(formatReminderOffset(60)).toBe("1 hour before");
    expect(formatReminderOffset(1440)).toBe("1 day before");
  });

  it("reads larger offsets as days and hours", () => {
    expect(formatReminderOffset(6997)).toBe("4 days, 20 hours before");
    expect(formatReminderOffset(4177)).toBe("2 days, 21 hours before");
    expect(formatReminderOffset(2880)).toBe("2 days before");
    expect(formatReminderOffset(1500)).toBe("1 day, 1 hour before");
    expect(formatReminderOffset(90)).toBe("1 hour, 30 min before");
    expect(formatReminderOffset(45)).toBe("45 min before");
  });
});
