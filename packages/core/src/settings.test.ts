import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { ServiceError } from "@taskboard/platform/errors";
import { describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULT_STAGES } from "./constants";
import { createBoard, ensureDefaultBoard, listStages } from "./services";
import { ensureAgentSeenAt, getAgentSeenCursor, getSettings, updateSettings } from "./settings";
import { createTestCtx } from "./testing";

describe("settings", () => {
  it("reads defaults from the environment and stores validated updates as JSON", async () => {
    const { db } = await useTestDb();
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      expect(await getSettings(db)).toEqual({
        timezone: "UTC",
        timeFormat: "auto",
        agentSeenAt: null,
        defaultStages: BUILT_IN_DEFAULT_STAGES,
      });

      process.env.TZ = "Europe/London";
      expect((await getSettings(db)).timezone).toBe("Europe/London");

      process.env.TZ = "+05:30";
      expect((await getSettings(db)).timezone).toBe("UTC");
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }

    expect(await updateSettings(db, { timezone: "asia/tehran", timeFormat: "24h" })).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
      defaultStages: BUILT_IN_DEFAULT_STAGES,
    });
    expect(await getSettings(db)).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
      defaultStages: BUILT_IN_DEFAULT_STAGES,
    });

    const rows = await db.select().from(schema.settings);
    expect(Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]))).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
    });

    await expect(updateSettings(db, { timezone: "Mars/Olympus_Mons" })).rejects.toThrow(/timezone/i);
    await expect(updateSettings(db, { timezone: "+05:30" })).rejects.toThrow(/timezone/i);
    await expect(updateSettings(db, { timeFormat: "25h" as never })).rejects.toThrow();
    expect(await getSettings(db)).toEqual({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: null,
      defaultStages: BUILT_IN_DEFAULT_STAGES,
    });
  });
});

describe("stored timezone", () => {
  it("falls back to the default for an offset stored before offsets were refused", async () => {
    const { db } = await useTestDb();
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      await db
        .insert(schema.settings)
        .values({ key: "timezone", value: JSON.stringify("+05:30"), updatedAt: "2026-01-01T00:00:00.000Z" })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify("+05:30") } });
      expect((await getSettings(db)).timezone).toBe("UTC");
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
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

  it("falls back to the built-in stages when the stored value is not valid", async () => {
    const { db } = await useTestDb();
    const at = "2026-01-01T00:00:00.000Z";
    for (const value of ["[]", '"Backlog"', '[{"name":""}]', "not json"]) {
      await db
        .insert(schema.settings)
        .values({ key: "defaultStages", value, updatedAt: at })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
      expect((await getSettings(db)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
    }
  });

  it("stores trimmed names and colors, and allows a name twice", async () => {
    const { db } = await useTestDb();
    await updateSettings(
      db,
      {
        defaultStages: [
          { name: "  Todo ", color: "" },
          { name: "Todo", color: " #9159d0 " },
        ],
      },
      new Date(),
      "admin",
    );
    expect((await getSettings(db)).defaultStages).toEqual([
      { name: "Todo", color: null },
      { name: "Todo", color: "#9159d0" },
    ]);
  });

  it.each([
    ["an empty list", []],
    ["an empty name", [{ name: "   ", color: null }]],
    ["a NUL in a name", [{ name: "Todo\u0000x", color: null }]],
    ["a NUL in a color", [{ name: "Todo", color: "#fff\u0000x" }]],
    ["a long name", [{ name: "x".repeat(101), color: null }]],
    ["a long color", [{ name: "Todo", color: "x".repeat(33) }]],
    ["a color that is not text", [{ name: "Todo", color: 7 as never }]],
    ["too many stages", Array.from({ length: 51 }, () => ({ name: "Todo", color: null }))],
  ])("rejects %s", async (_label, defaultStages) => {
    const { db } = await useTestDb();
    let error: unknown;
    try {
      await updateSettings(db, { defaultStages });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe("invalid");
    expect((await getSettings(db)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("refuses default stages from a non-admin while allowing their other settings", async () => {
    const { db } = await useTestDb();
    await expect(updateSettings(db, { defaultStages: custom }, new Date(), "member")).rejects.toMatchObject({
      code: "forbidden",
    });
    expect((await getSettings(db)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
    expect(await updateSettings(db, { timezone: "UTC" }, new Date(), "member")).toMatchObject({
      timezone: "UTC",
    });
  });

  it("gives them to new boards only, unless the board names its own stages", async () => {
    const ctx = await createTestCtx();
    const before = await createBoard(ctx, { name: "Before" });
    expect(look(before.stages)).toEqual(BUILT_IN_DEFAULT_STAGES);

    await updateSettings(ctx.db, { defaultStages: custom }, new Date(), "admin");
    expect(look((await createBoard(ctx, { name: "After" })).stages)).toEqual(custom);
    expect(look((await createBoard(ctx, { name: "Empty", stages: [] })).stages)).toEqual(custom);
    expect(look((await createBoard(ctx, { name: "Own", stages: ["One", "Two"] })).stages)).toEqual([
      { name: "One", color: null },
      { name: "Two", color: null },
    ]);
    expect(look(await listStages(ctx, before.id))).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("gives them to the first board when it is made on demand", async () => {
    const ctx = await createTestCtx();
    await updateSettings(ctx.db, { defaultStages: custom }, new Date(), "admin");
    expect(look((await ensureDefaultBoard(ctx)).stages)).toEqual(custom);
  });
});

it("checks the acting account is still enabled and still allowed inside the settings transaction", async () => {
  const { db } = await useTestDb();
  const at = "2026-01-01T00:00:00.000Z";
  await db.insert(schema.users).values([
    {
      id: "owner-enabled",
      username: "owner",
      email: "owner@example.com",
      passwordHash: "unused",
      role: "owner",
    },
    {
      id: "owner-disabled",
      username: "disabled",
      email: "disabled@example.com",
      passwordHash: "unused",
      role: "admin",
      disabledAt: at,
    },
    {
      id: "member",
      username: "member",
      email: "member@example.com",
      passwordHash: "unused",
      role: "member",
    },
  ]);
  const stages = [{ name: "Only", color: null }];
  await updateSettings(db, { defaultStages: stages }, new Date(), {
    userId: "owner-enabled",
    role: "owner",
  });
  expect((await getSettings(db)).defaultStages).toEqual(stages);

  // A stale role in the request must not let a demoted account change shared settings.
  await expect(
    updateSettings(db, { defaultStages: [{ name: "Nope", color: null }] }, new Date(), {
      userId: "member",
      role: "owner",
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  // An account disabled after its request started cannot write any setting.
  await expect(
    updateSettings(db, { timezone: "Europe/Berlin" }, new Date(), {
      userId: "owner-disabled",
      role: "owner",
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect((await getSettings(db)).defaultStages).toEqual(stages);
  expect((await getSettings(db)).timezone).toBe("UTC");
});

describe("settings writes", () => {
  it("writes updated keys in sorted order", async () => {
    const { db } = await useTestDb();
    const keys: string[] = [];
    const wrapped = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "transaction") {
          return async (fn: (tx: unknown) => unknown) =>
            await target.transaction(async (tx) => {
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === "insert") {
                    return (table: unknown) => {
                      const builder = txTarget.insert(table as never) as unknown as {
                        values: (value: unknown) => unknown;
                      };
                      const originalValues = builder.values.bind(builder);
                      builder.values = (value: unknown) => {
                        if (table === schema.settings) {
                          keys.push((value as { key: string }).key);
                        }
                        return originalValues(value);
                      };
                      return builder;
                    };
                  }
                  const value = Reflect.get(txTarget, txProp, txReceiver);
                  return typeof value === "function" ? value.bind(txTarget) : value;
                },
              });
              return await fn(wrappedTx);
            });
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await updateSettings(
      wrapped,
      {
        timezone: "UTC",
        timeFormat: "24h",
        defaultStages: [{ name: "Todo", color: null }],
      },
      new Date(),
      "admin",
    );
    expect(keys).toEqual(["defaultStages", "timeFormat", "timezone"]);
  });

  it("creates one agent seen marker when called concurrently and keeps an existing one", async () => {
    const { db } = await useTestDb();
    const times = Array.from({ length: 8 }, (_, index) => `2026-01-0${index + 1}T00:00:00.000Z`);
    const results = await Promise.all(times.map((time) => ensureAgentSeenAt(db, time)));
    expect(new Set(results).size).toBe(1);
    const cursor = await getAgentSeenCursor(db);
    expect(cursor?.at).toBe(results[0]);
    expect(await ensureAgentSeenAt(db, "2026-02-01T00:00:00.000Z")).toBe(results[0]);
    expect((await getAgentSeenCursor(db))?.at).toBe(results[0]);
  });

  it("replaces an invalid stored agent seen marker", async () => {
    const { db } = await useTestDb();
    await db.insert(schema.settings).values([
      {
        key: "agentSeenAt",
        value: JSON.stringify("not a date"),
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        key: "agentSeenRowId",
        value: JSON.stringify(999999),
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    const at = "2026-01-02T00:00:00.000Z";
    expect(await ensureAgentSeenAt(db, at)).toBe(at);
    expect(await getAgentSeenCursor(db)).toEqual({ at, eventId: null, rowId: 0 });
  });
});
