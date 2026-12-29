import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULT_STAGES } from "./constants";
import type { Ctx } from "./ctx";
import { type OwnSettingsPatch, updateOwnSettings } from "./ownSettings";
import { archiveBoard, createBoard, ensureDefaultBoard, getDefaultBoardId, listStages } from "./services";
import { getSettings, getSharedSettings, updateSettings } from "./settings";
import { createTestCtx, testDb } from "./testing";

/** Changes a person's own settings and reads them back the way a screen does. */
async function changeOwn(ctx: Ctx, patch: OwnSettingsPatch) {
  await updateOwnSettings(testDb(ctx), String(ctx.userId), patch, ctx.now());
  return await getSettings(ctx);
}

describe("settings", () => {
  it("reads shared defaults from the environment and stores personal and shared updates", async () => {
    const admin = await createTestCtx({ role: "admin" });
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      expect(await getSharedSettings(admin)).toEqual({
        timezone: "UTC",
        defaultStages: BUILT_IN_DEFAULT_STAGES,
      });

      process.env.TZ = "Europe/London";
      expect((await getSharedSettings(admin)).timezone).toBe("Europe/London");

      process.env.TZ = "+05:30";
      expect((await getSharedSettings(admin)).timezone).toBe("UTC");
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

    await changeOwn(admin, { timezone: "asia/tehran", timeFormat: "24h" });
    const updated = await updateSettings(admin, {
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

    expect(await admin.ws.select().from(schema.workspaces)).toMatchObject([
      { timezone: "Asia/Karachi", defaultStages: null },
    ]);
    const personalRows = await admin.server.select().from(schema.userSettings);
    expect(personalRows.find((row) => row.userId === admin.userId)).toMatchObject({
      timezone: "Asia/Tehran",
      timeFormat: "24h",
    });

    await expect(changeOwn(admin, { timezone: "Mars/Olympus_Mons" })).rejects.toThrow(/timezone/i);
    await expect(changeOwn(admin, { timezone: "+05:30" })).rejects.toThrow(/timezone/i);
    await expect(changeOwn(admin, { timeFormat: "25h" as never })).rejects.toThrow();
    expect(await getSettings(admin)).toEqual(updated);
  });

  it("keeps personal settings separate for each person", async () => {
    const alex = await createTestCtx({ actor: "alex", role: "member" });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair", role: "member" });
    await changeOwn(alex, { timezone: "America/New_York", timeFormat: "24h" });
    await changeOwn(blair, { timezone: "Asia/Tokyo", timeFormat: "12h" });
    expect((await getSettings(alex)).personal.timezone).toBe("America/New_York");
    expect((await getSettings(alex)).personal.timeFormat).toBe("24h");
    expect((await getSettings(blair)).personal.timezone).toBe("Asia/Tokyo");
    expect((await getSettings(blair)).personal.timeFormat).toBe("12h");
  });

  it("never lets an API key change personal settings", async () => {
    const ctx = await createTestCtx({ actor: "token:agent", role: null });
    await expect(updateSettings(ctx, { personal: { defaultBoardId: null } })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(updateSettings(ctx, { shared: { timezone: "Asia/Tokyo" } })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("personal settings patches", () => {
  it("uses the zone of the server when a missing user_settings row only gets timeFormat", async () => {
    const ctx = await createTestCtx({ actor: "alex", role: "member" });
    await testDb(ctx).update(schema.workspaces).set({ timezone: "Europe/Berlin" });
    await ctx.server.delete(schema.userSettings).where(eq(schema.userSettings.userId, ctx.userId as string));

    const first = await changeOwn(ctx, { timeFormat: "24h" });
    expect(first.personal).toMatchObject({ timezone: "UTC", timeFormat: "24h" });
    expect(
      (await ctx.server.select().from(schema.userSettings)).find((row) => row.userId === ctx.userId),
    ).toMatchObject({
      timezone: "UTC",
      timeFormat: "24h",
    });

    await changeOwn(ctx, { timezone: "Asia/Tokyo" });
    const third = await changeOwn(ctx, { timeFormat: "12h" });
    expect(third.personal).toMatchObject({ timezone: "Asia/Tokyo", timeFormat: "12h" });
  });

  it("writes user_settings in one upsert for both fields", async () => {
    const ctx = await createTestCtx({ actor: "alex", role: "member" });
    await ctx.server.delete(schema.userSettings).where(eq(schema.userSettings.userId, ctx.userId as string));
    await testDb(ctx).execute(sql.raw("create table user_settings_writes (n int)"));
    await testDb(ctx).execute(
      sql.raw(
        "create function log_user_settings_write() returns trigger language plpgsql as $$ begin insert into user_settings_writes values (1); return new; end $$",
      ),
    );
    await testDb(ctx).execute(
      sql.raw(
        "create trigger log_user_settings_write after insert or update on user_settings for each row execute function log_user_settings_write()",
      ),
    );
    const writes = async () => {
      const result = await testDb(ctx).execute<{ n: number }>(
        sql`select count(*)::int as n from user_settings_writes`,
      );
      return Number(result.rows[0]?.n ?? 0);
    };
    await changeOwn(ctx, { timezone: "Asia/Tokyo", timeFormat: "24h" });
    expect(await writes()).toBe(1);
    await changeOwn(ctx, { timeFormat: "12h" });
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
    const [state] = await ctx.ws
      .select()
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, ctx.userId as string));
    expect(state?.defaultBoardId).toBeNull();
  });
});

describe("stored timezone", () => {
  it("falls back to the default for an offset stored before offsets were refused", async () => {
    const ctx = await createTestCtx();
    const originalTz = process.env.TZ;
    try {
      delete process.env.TZ;
      await testDb(ctx).update(schema.workspaces).set({ timezone: "+05:30" });
      expect((await getSharedSettings(ctx)).timezone).toBe("UTC");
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
    const ctx = await createTestCtx();
    for (const value of ["[]", '"Backlog"', '[{"name":""}]']) {
      await testDb(ctx).execute(sql`update workspaces set default_stages = ${value}::jsonb`);
      expect((await getSharedSettings(ctx)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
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
    expect((await getSharedSettings(admin)).defaultStages).toEqual([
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
    expect((await getSharedSettings(admin)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
  });

  it("refuses shared settings from a member while allowing their personal settings", async () => {
    const member = await createTestCtx({ role: "member" });
    await expect(updateSettings(member, { shared: { defaultStages: custom } })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect((await getSharedSettings(member)).defaultStages).toEqual(BUILT_IN_DEFAULT_STAGES);
    expect(await changeOwn(member, { timezone: "Europe/Berlin" })).toMatchObject({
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
  expect((await getSharedSettings(owner)).defaultStages).toEqual(stages);

  // A stale role in the request must not let a demoted account change shared settings.
  const demotedBase = await createTestCtx({ db: testDb(owner), actor: "demoted", role: "member" });
  const demoted = { ...demotedBase, role: "owner" as const };
  await expect(
    updateSettings(demoted, { shared: { defaultStages: [{ name: "Nope", color: null }] } }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect((await getSharedSettings(owner)).defaultStages).toEqual(stages);

  // An account disabled after its request started cannot write any setting.
  const disabled = await createTestCtx({ db: testDb(owner), actor: "disabled", role: "admin" });
  const staleDisabled = { ...disabled, role: "owner" as const };
  await owner.server
    .update(schema.users)
    .set({ disabledAt: "2026-01-01T00:00:00.000Z" })
    .where(eq(schema.users.id, disabled.userId as string));
  await expect(changeOwn(staleDisabled, { timezone: "Europe/Berlin" })).rejects.toMatchObject({
    code: "forbidden",
  });
  expect((await getSharedSettings(owner)).timezone).toBe("UTC");
});
