import { expect, it } from "vitest";
import { compareCalendarTasks } from "./calendarOrder";

const entry = (title: string, fields: Partial<Parameters<typeof compareCalendarTasks>[0]> = {}) => ({
  day: "2026-05-04",
  at: null,
  priority: "none" as const,
  title,
  ...fields,
});

it("lists a day by time first, then by priority and title", () => {
  const sorted = [
    entry("First on the next day", { day: "2026-05-05", at: "2026-05-05T06:00:00.000Z" }),
    entry("Without either, b"),
    entry("Without either, a"),
    entry("Low", { priority: "low" }),
    entry("High", { priority: "high" }),
    entry("Normal", { priority: "normal" }),
    entry("At nine", { at: "2026-05-04T09:00:00.000Z" }),
    entry("At nine, high", { at: "2026-05-04T09:00:00.000Z", priority: "high" }),
    entry("At eight", { at: "2026-05-04T08:00:00.000Z" }),
  ].sort(compareCalendarTasks);
  expect(sorted.map(({ title }) => title)).toEqual([
    "At eight",
    "At nine, high",
    "At nine",
    "High",
    "Normal",
    "Low",
    "Without either, a",
    "Without either, b",
    "First on the next day",
  ]);
});

it("orders titles without looking at case, accents or the language of the machine", () => {
  const titles = ["Zebra", "ähnlich", "apple", "Öl", "Apple", "orange"];
  const sorted = titles.map((title) => entry(title)).sort(compareCalendarTasks);
  expect(sorted.map(({ title }) => title)).toEqual(["ähnlich", "Apple", "apple", "Öl", "orange", "Zebra"]);
});
