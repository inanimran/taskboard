import { describe, expect, it } from "vitest";
import { openDb } from "../db";
import * as schema from "../schema";
import { getSettings, updateSettings } from "../settings";

describe("settings", () => {
  it("reads defaults from the environment and stores validated updates as JSON", () => {
    const db = openDb(":memory:");
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      expect(getSettings(db)).toEqual({ timezone: "UTC", timeFormat: "auto", agentSeenAt: null });

      process.env.TZ = "Europe/London";
      expect(getSettings(db).timezone).toBe("Europe/London");
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }

    expect(updateSettings(db, { timezone: "asia/tehran", timeFormat: "24h" })).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
    });
    expect(getSettings(db)).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
    });

    const rows = db.select().from(schema.settings).all();
    expect(Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]))).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
    });

    expect(() => updateSettings(db, { timezone: "Mars/Olympus_Mons" })).toThrow(/timezone/i);
    expect(() => updateSettings(db, { timeFormat: "25h" as never })).toThrow();
    expect(getSettings(db)).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
    });
  });
});
