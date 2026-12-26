import { openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULT_STAGES } from "./constants";
import { createTestCtx } from "./ctx";
import { createBoard, ensureDefaultBoard, listStages } from "./services";
import { getSettings, updateSettings } from "./settings";

describe("settings", () => {
  it("reads defaults from the environment and stores validated updates as JSON", () => {
    const db = openDb(":memory:");
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      expect(getSettings(db)).toEqual({
        timezone: "UTC",
        timeFormat: "auto",
        agentSeenAt: null,
        defaultStages: BUILT_IN_DEFAULT_STAGES,
      });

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
      defaultStages: BUILT_IN_DEFAULT_STAGES,
    });
    expect(getSettings(db)).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
      defaultStages: BUILT_IN_DEFAULT_STAGES,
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
      defaultStages: BUILT_IN_DEFAULT_STAGES,
    });
  });
});

describe("default stages", () => {
  const custom = [
    { name: "Todo", color: null },
    { name: "Review", color: "#9159d0" },
    { name: "Shipped", color: "#3e9e5f" },
  ];
  const look = (stages: { name: string; color: string | null }[]) =>
    stages.map(({ name, color }) => ({ name, color }));

  it("falls back to the built-in stages when the stored value is not valid", () => {
    const db = openDb(":memory:");
    const at = "2026-01-01T00:00:00.000Z";
    for (const value of ["[]", '"Backlog"', '[{"name":""}]', "not json"]) {
      db.insert(schema.settings)
        .values({ key: "defaultStages", value, updatedAt: at })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
        .run();
      expect(getSettings(db).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
    }
  });

  it("stores trimmed names and colors, and allows a name twice", () => {
    const db = openDb(":memory:");
    updateSettings(db, {
      defaultStages: [
        { name: "  Todo ", color: "" },
        { name: "Todo", color: " #9159d0 " },
      ],
    });
    expect(getSettings(db).defaultStages).toEqual([
      { name: "Todo", color: null },
      { name: "Todo", color: "#9159d0" },
    ]);
  });

  it.each([
    ["an empty list", []],
    ["an empty name", [{ name: "   ", color: null }]],
    ["a long name", [{ name: "x".repeat(101), color: null }]],
    ["a long color", [{ name: "Todo", color: "x".repeat(33) }]],
    ["a color that is not text", [{ name: "Todo", color: 7 as never }]],
    ["too many stages", Array.from({ length: 51 }, () => ({ name: "Todo", color: null }))],
  ])("rejects %s", (_label, defaultStages) => {
    const db = openDb(":memory:");
    let error: unknown;
    try {
      updateSettings(db, { defaultStages });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe("invalid");
    expect(getSettings(db).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("gives them to new boards only, unless the board names its own stages", () => {
    const ctx = createTestCtx();
    const before = createBoard(ctx, { name: "Before" });
    expect(look(before.stages)).toEqual(BUILT_IN_DEFAULT_STAGES);

    updateSettings(ctx.db, { defaultStages: custom });
    expect(look(createBoard(ctx, { name: "After" }).stages)).toEqual(custom);
    expect(look(createBoard(ctx, { name: "Empty", stages: [] }).stages)).toEqual(custom);
    expect(look(createBoard(ctx, { name: "Own", stages: ["One", "Two"] }).stages)).toEqual([
      { name: "One", color: null },
      { name: "Two", color: null },
    ]);
    expect(look(listStages(ctx, before.id))).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("gives them to the first board when it is made on demand", () => {
    const ctx = createTestCtx();
    updateSettings(ctx.db, { defaultStages: custom });
    expect(look(ensureDefaultBoard(ctx).stages)).toEqual(custom);
  });
});
