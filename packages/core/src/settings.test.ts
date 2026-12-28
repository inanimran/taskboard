import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { ServiceError } from "@taskboard/platform/errors";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULT_STAGES } from "./constants";
import { archiveBoard, createBoard, ensureDefaultBoard, getDefaultBoardId, listStages } from "./services";
import { getSettings, getSharedSettings, updateSettings } from "./settings";
import { createTestCtx } from "./testing";

describe("settings", () => {
  it("reads shared defaults from the environment and stores personal and shared updates", async () => {
    const admin = await createTestCtx({ role: "admin" });
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      expect(await getSharedSettings(admin.db)).toEqual({
        timezone: "UTC",
        defaultStages: BUILT_IN_DEFAULT_STAGES,
      });

      process.env.TZ = "Europe/London";
      expect((await getSharedSettings(admin.db)).timezone).toBe("Europe/London");

      process.env.TZ = "+05:30";
      expect((await getSharedSettings(admin.db)).timezone).toBe("UTC");
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }

    const before = await getSettings(admin);
    expect(before.personal).toMatchObject({
      timezone: "UTC",
      timeFormat: "auto",
      agentSeenAt: before.personal.agentSeenAt,
    });
    expect(before.personal.agentSeenAt).toBeTruthy();
    expect(before.shared).toEqual({ timezone: "UTC", defaultStages: BUILT_IN_DEFAULT_STAGES });

    const updated = await updateSettings(admin, {
      personal: { timezone: "asia/tehran", timeFormat: "24h" },
      shared: { timezone: "Asia/Karachi" },
    });
    expect(updated.personal).toMatchObject({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
      agentSeenAt: before.personal.agentSeenAt,
    });
    expect(updated.shared).toEqual({ timezone: "Asia/Karachi", defaultStages: BUILT_IN_DEFAULT_STAGES });
    expect(await getSettings(admin)).toEqual(updated);
    expect((await getSettings(admin)).personal).toEqual(updated.personal);

    const sharedRows = await admin.db.select().from(schema.settings);
    expect(Object.fromEntries(sharedRows.map((r) => [r.key, JSON.parse(r.value)]))).toEqual({
      timezone: "Asia/Karachi",
    });
    const personalRows = await admin.db.select().from(schema.userSettings);
    expect(personalRows.find((row) => row.userId === admin.userId)).toMatchObject({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
    });

    await expect(updateSettings(admin, { personal: { timezone: "Mars/Olympus_Mons" } })).rejects.toThrow(
      /timezone/i,
    );
    await expect(updateSettings(admin, { personal: { timezone: "+05:30" } })).rejects.toThrow(/timezone/i);
    await expect(updateSettings(admin, { personal: { timeFormat: "25h" as never } })).rejects.toThrow();
    expect(await getSettings(admin)).toEqual(updated);
  });

  it("keeps personal settings separate for each person", async () => {
    const alex = await createTestCtx({ actor: "alex", role: "member" });
    const blair = await createTestCtx({ db: alex.db, actor: "blair", role: "member" });
    await updateSettings(alex, { personal: { timezone: "America/New_York", timeFormat: "24h" } });
    await updateSettings(blair, { personal: { timezone: "Asia/Tokyo", timeFormat: "12h" } });
    expect((await getSettings(alex)).personal.timezone).toBe("America/New_York");
    expect((await getSettings(alex)).personal.timeFormat).toBe("24h");
    expect((await getSettings(blair)).personal.timezone).toBe("Asia/Tokyo");
    expect((await getSettings(blair)).personal.timeFormat).toBe("12h");
  });

  it("never lets an API key change personal settings", async () => {
    const ctx = await createTestCtx({ actor: "token:agent", role: null });
    await expect(updateSettings(ctx, { personal: { timezone: "Asia/Tokyo" } })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(updateSettings(ctx, { shared: { timezone: "Asia/Tokyo" } })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("personal settings patches", () => {
  it("uses the shared zone when a missing user_settings row only gets timeFormat", async () => {
    const ctx = await createTestCtx({ actor: "alex", role: "member" });
    await ctx.db
      .insert(schema.settings)
      .values({
        key: "timezone",
        value: JSON.stringify("Europe/Berlin"),
        updatedAt: "2026-01-01T00:00:00.000Z",
      })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify("Europe/Berlin") } });
    await ctx.db.delete(schema.userSettings).where(eq(schema.userSettings.userId, ctx.userId as string));

    const first = await updateSettings(ctx, { personal: { timeFormat: "24h" } });
    expect(first.personal).toMatchObject({ timezone: "Europe/Berlin", timeFormat: "24h" });
    expect(
      (await ctx.db.select().from(schema.userSettings)).find((row) => row.userId === ctx.userId),
    ).toMatchObject({
      timezone: "Europe/Berlin",
      timeFormat: "24h",
    });

    await updateSettings(ctx, { personal: { timezone: "Asia/Tokyo" } });
    const third = await updateSettings(ctx, { personal: { timeFormat: "12h" } });
    expect(third.personal).toMatchObject({ timezone: "Asia/Tokyo", timeFormat: "12h" });
  });

  it("writes user_settings in one upsert for both fields", async () => {
    const ctx = await createTestCtx({ actor: "alex", role: "member" });
    await ctx.db.delete(schema.userSettings).where(eq(schema.userSettings.userId, ctx.userId as string));
    await ctx.db.execute(sql.raw("create table user_settings_writes (n int)"));
    await ctx.db.execute(
      sql.raw(
        "create function log_user_settings_write() returns trigger language plpgsql as $$ begin insert into user_settings_writes values (1); return new; end $$",
      ),
    );
    await ctx.db.execute(
      sql.raw(
        "create trigger log_user_settings_write after insert or update on user_settings for each row execute function log_user_settings_write()",
      ),
    );
    const writes = async () => {
      const result = await ctx.db.execute<{ n: number }>(
        sql`select count(*)::int as n from user_settings_writes`,
      );
      return Number(result.rows[0]?.n ?? 0);
    };
    await updateSettings(ctx, { personal: { timezone: "Asia/Tokyo", timeFormat: "24h" } });
    expect(await writes()).toBe(1);
    await updateSettings(ctx, { personal: { timeFormat: "12h" } });
    expect(await writes()).toBe(2);
  });

  it("sets and clears the default board through the shared default-board write", async () => {
    const ctx = await createTestCtx({ actor: "alex", role: "owner" });
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });

    await updateSettings(ctx, { personal: { defaultBoardId: beta.id } });
    expect(await getDefaultBoardId(ctx)).toBe(beta.id);
    await archiveBoard(ctx, beta.id, true);
    await expect(updateSettings(ctx, { personal: { defaultBoardId: beta.id } })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(updateSettings(ctx, { personal: { defaultBoardId: "missing" } })).rejects.toMatchObject({
      code: "not_found",
    });
    const cleared = await updateSettings(ctx, { personal: { defaultBoardId: null } });
    expect(cleared.personal.defaultBoardId).toBe(alpha.id);
    const [state] = await ctx.db
      .select()
      .from(schema.userWorkspaceState)
      .where(eq(schema.userWorkspaceState.userId, ctx.userId as string));
    expect(state?.defaultBoardId).toBeNull();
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
      expect((await getSharedSettings(db)).timezone).toBe("UTC");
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
      expect((await getSharedSettings(db)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
    }
  });

  it("stores trimmed names and colors, and allows a name twice", async () => {
    const admin = await createTestCtx({ role: "admin" });
    await updateSettings(admin, {
      shared: {
        defaultStages: [
          { name: "  Todo ", color: "" },
          { name: "Todo", color: " #9159d0 " },
        ],
      },
    });
    expect((await getSharedSettings(admin.db)).defaultStages).toEqual([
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
    const admin = await createTestCtx({ role: "admin" });
    let error: unknown;
    try {
      await updateSettings(admin, { shared: { defaultStages } });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe("invalid");
    expect((await getSharedSettings(admin.db)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("refuses shared settings from a member while allowing their personal settings", async () => {
    const member = await createTestCtx({ role: "member" });
    await expect(updateSettings(member, { shared: { defaultStages: custom } })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect((await getSharedSettings(member.db)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
    expect(await updateSettings(member, { personal: { timezone: "Europe/Berlin" } })).toMatchObject({
      personal: { timezone: "Europe/Berlin" },
    });
  });

  it("gives them to new boards only, unless the board names its own stages", async () => {
    const admin = await createTestCtx({ role: "admin" });
    const before = await createBoard(admin, { name: "Before" });
    expect(look(before.stages)).toEqual(BUILT_IN_DEFAULT_STAGES);

    await updateSettings(admin, { shared: { defaultStages: custom } });
    expect(look((await createBoard(admin, { name: "After" })).stages)).toEqual(custom);
    expect(look((await createBoard(admin, { name: "Empty", stages: [] })).stages)).toEqual(custom);
    expect(look((await createBoard(admin, { name: "Own", stages: ["One", "Two"] })).stages)).toEqual([
      { name: "One", color: null },
      { name: "Two", color: null },
    ]);
    expect(look(await listStages(admin, before.id))).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("gives them to the first board when it is made on demand", async () => {
    const admin = await createTestCtx({ role: "admin" });
    await updateSettings(admin, { shared: { defaultStages: custom } });
    expect(look((await ensureDefaultBoard(admin)).stages)).toEqual(custom);
  });
});

it("checks the acting account is still enabled and still allowed inside the settings transaction", async () => {
  const owner = await createTestCtx({ actor: "owner", role: "owner" });
  const stages = [{ name: "Only", color: null }];
  await updateSettings(owner, { shared: { defaultStages: stages } });
  expect((await getSharedSettings(owner.db)).defaultStages).toEqual(stages);

  // A stale role in the request must not let a demoted account change shared settings.
  const demotedBase = await createTestCtx({ db: owner.db, actor: "demoted", role: "member" });
  const demoted = { ...demotedBase, role: "owner" as const };
  await expect(
    updateSettings(demoted, { shared: { defaultStages: [{ name: "Nope", color: null }] } }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect((await getSharedSettings(owner.db)).defaultStages).toEqual(stages);

  // An account disabled after its request started cannot write any setting.
  const disabled = await createTestCtx({ db: owner.db, actor: "disabled", role: "admin" });
  const staleDisabled = { ...disabled, role: "owner" as const };
  await owner.db
    .update(schema.users)
    .set({ disabledAt: "2026-01-01T00:00:00.000Z" })
    .where(eq(schema.users.id, disabled.userId as string));
  await expect(
    updateSettings(staleDisabled, { personal: { timezone: "Europe/Berlin" } }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect((await getSharedSettings(owner.db)).timezone).toBe("UTC");
});

describe("settings writes", () => {
  it("writes shared keys in sorted order", async () => {
    const admin = await createTestCtx({ role: "admin" });
    const keys: string[] = [];
    const wrapped = new Proxy(admin.db, {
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
      { ...admin, db: wrapped },
      {
        shared: {
          timezone: "UTC",
          defaultStages: [{ name: "Todo", color: null }],
        },
      },
    );
    expect(keys).toEqual(["defaultStages", "timezone"]);
  });
});
