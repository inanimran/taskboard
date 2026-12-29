import type { UserListItem } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { calendarAssigneeLabel, calendarAssigneeOptions, calendarAssigneeQuery } from "./calendarFilter";

const users: UserListItem[] = [
  { id: "u-me", username: "alice", disabled: false },
  { id: "u-bob", username: "bob", disabled: false },
  { id: "u-off", username: "carol", disabled: true },
];

describe("calendar assignee filter", () => {
  it("passes the same filter to the calendar and the no date drawer", () => {
    expect(calendarAssigneeQuery("all")).toBeUndefined();
    expect(calendarAssigneeQuery("mine")).toBe("me,unassigned");
    expect(calendarAssigneeQuery("me")).toBe("me");
    expect(calendarAssigneeQuery("unassigned")).toBe("unassigned");
    expect(calendarAssigneeQuery("u-bob")).toBe("u-bob");
  });

  it("lists everyone, mine and unassigned, me, unassigned and enabled people without a prefix", () => {
    const options = calendarAssigneeOptions(users, { id: "u-me", username: "alice" }, "all");
    expect(options.map((option) => option.label)).toEqual([
      "Everyone",
      "Mine & unassigned",
      "Me",
      "Unassigned",
      "bob",
    ]);
    expect(options.every((option) => !option.label.startsWith("Assignee:"))).toBe(true);
    expect(calendarAssigneeLabel("mine", users)).toBe("Mine & unassigned");
    expect(calendarAssigneeLabel("u-bob", users)).toBe("bob");
    expect(calendarAssigneeLabel("me", [])).toBe("Me");
    expect(calendarAssigneeLabel("all", [])).toBe("Everyone");
  });

  it("keeps a turned-off person selected so the filter stays visible", () => {
    const options = calendarAssigneeOptions(users, { id: "u-me", username: "alice" }, "u-off");
    expect(options.at(-1)).toMatchObject({ value: "u-off", label: "carol", user: { disabled: true } });
    expect(calendarAssigneeLabel("u-off", users)).toBe("carol");
  });
});
