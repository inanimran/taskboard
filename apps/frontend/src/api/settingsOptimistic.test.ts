import type { Settings } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { applySettingsPatch, restoredSettings, settingsInvalidation } from "./settingsOptimistic";

const base: Settings = {
  personal: {
    timezone: "UTC",
    timeFormat: "auto",
    defaultBoardId: "board-1",
    agentSeenAt: "2026-12-28T00:00:00.000Z",
  },
  shared: {
    timezone: "UTC",
    defaultStages: [{ name: "Backlog", color: null }],
  },
};

describe("optimistic settings", () => {
  it("shows a personal change at once without changing the old settings", () => {
    const next = applySettingsPatch(base, {
      personal: { timezone: "Europe/Berlin", timeFormat: "24h", defaultBoardId: "board-2" },
    });
    expect(next.personal).toMatchObject({
      timezone: "Europe/Berlin",
      timeFormat: "24h",
      defaultBoardId: "board-2",
    });
    expect(base.personal).toMatchObject({
      timezone: "UTC",
      timeFormat: "auto",
      defaultBoardId: "board-1",
    });
  });

  it("shows a shared time zone or stage change without touching the old shared settings", () => {
    const next = applySettingsPatch(base, {
      shared: { timezone: "Asia/Tokyo", defaultStages: [{ name: "Todo", color: "#fff" }] },
    });
    expect(next.shared).toEqual({
      timezone: "Asia/Tokyo",
      defaultStages: [{ name: "Todo", color: "#fff" }],
    });
    expect(base.shared).toEqual({
      timezone: "UTC",
      defaultStages: [{ name: "Backlog", color: null }],
    });
    const nextStage = next.shared.defaultStages[0];
    expect(nextStage).toBeDefined();
    if (nextStage) nextStage.name = "Changed";
    expect(base.shared.defaultStages[0]?.name).toBe("Backlog");
  });

  it("goes back to the previous value when a change fails", () => {
    const optimistic = applySettingsPatch(base, { personal: { timezone: "Europe/Berlin" } });
    expect(optimistic.personal.timezone).toBe("Europe/Berlin");
    const back = restoredSettings(base);
    expect(back).toBe(base);
    expect(back?.personal.timezone).toBe("UTC");
  });
});

describe("settings invalidation", () => {
  it("refreshes only settings for a time format change", () => {
    expect(settingsInvalidation({ personal: { timeFormat: "24h" } })).toEqual({
      taskViews: false,
      boards: false,
      boardDetails: false,
    });
  });

  it("refreshes boards (and not task views) for a default board change, and task views for a time zone", () => {
    expect(settingsInvalidation({ personal: { defaultBoardId: "b2" } })).toEqual({
      taskViews: false,
      boards: true,
      boardDetails: true,
    });
    expect(settingsInvalidation({ personal: { timezone: "Asia/Tokyo" } })).toEqual({
      taskViews: true,
      boards: false,
      boardDetails: false,
    });
    expect(settingsInvalidation({ shared: { defaultStages: [{ name: "Todo", color: null }] } })).toEqual({
      taskViews: false,
      boards: false,
      boardDetails: false,
    });
  });
});
