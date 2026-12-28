import { settings, userSettings } from "@taskboard/database/schema";
import { canManageMember, lockUsers } from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { decodeSettingValue } from "./accountState";
import { type Ctx, tx } from "./ctx";
import { defaultBoardIdSql } from "./services/boardDefaults";
import { writeDefaultBoard } from "./services/boards";
import {
  builtInDefaultStageList,
  defaultStagesField,
  getSharedSettings,
  parseSharedTimezone,
  type SharedSettings,
  timezoneSchema,
} from "./sharedSettings";
import { TIME_FORMATS, type TimeFormat } from "./time";

export { type AgentSeenCursor, getAgentSeenCursor, storeAgentSeenCursor } from "./agentSeen";
export { getSharedSettings, type SharedSettings, timezoneSchema } from "./sharedSettings";

const timestampField = z
  .string()
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid timestamp")
  .transform((value) => new Date(value).toISOString());

const timeFormatField = z.enum(TIME_FORMATS);

const personalPatchSchema = z
  .object({
    timezone: timezoneSchema.optional(),
    timeFormat: timeFormatField.optional(),
    defaultBoardId: z.string().min(1).max(64).nullable().optional(),
  })
  .strict();

const sharedPatchSchema = z
  .object({
    timezone: timezoneSchema.optional(),
    defaultStages: defaultStagesField.optional(),
  })
  .strict();

export const settingsPatchSchema = z
  .object({
    personal: personalPatchSchema.optional(),
    shared: sharedPatchSchema.optional(),
  })
  .strict();

export type PersonalSettings = {
  timezone: string;
  timeFormat: TimeFormat;
  defaultBoardId: string | null;
  agentSeenAt: string | null;
};

export type Settings = {
  personal: PersonalSettings;
  shared: SharedSettings;
};

export type PersonalSettingsPatch = z.infer<typeof personalPatchSchema>;
export type SharedSettingsPatch = z.infer<typeof sharedPatchSchema>;
export type SettingsPatch = z.input<typeof settingsPatchSchema>;

/** All settings: the caller's personal ones and the shared ones, in one query. */
export async function getSettings(ctx: Ctx): Promise<Settings> {
  const result = await ctx.db.execute<{
    shared_timezone: string | null;
    shared_stages: string | null;
    timezone: string | null;
    time_format: string | null;
    agent_seen_at: string | null;
    user_created_at: string | null;
    default_board_id: string | null;
  }>(sql`
    select
      (select value from settings where key = 'timezone') as shared_timezone,
      (select value from settings where key = 'defaultStages') as shared_stages,
      us.timezone as timezone,
      us.time_format as time_format,
      to_char(ws.agent_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as agent_seen_at,
      to_char((select created_at from users where id = ${ctx.userId ?? ""}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as user_created_at,
      ${defaultBoardIdSql(ctx.userId)} as default_board_id
    from (select 1) x
    left join user_settings us on us.user_id = ${ctx.userId ?? ""}
    left join user_workspace_state ws on ws.user_id = ${ctx.userId ?? ""}
  `);
  const row = result.rows[0];
  const sharedTz = parseSharedTimezone(row?.shared_timezone ?? null);
  const sharedStages = defaultStagesField.safeParse(decodeSettingValue(row?.shared_stages));
  const timezone = timezoneSchema.safeParse(row?.timezone ?? undefined);
  const format = timeFormatField.safeParse(row?.time_format);
  const seen = timestampField.safeParse(row?.agent_seen_at ?? undefined);
  const created = timestampField.safeParse(row?.user_created_at ?? undefined);
  return {
    personal: {
      timezone: timezone.success ? timezone.data : sharedTz,
      timeFormat: format.success ? format.data : "auto",
      defaultBoardId: row?.default_board_id ?? null,
      agentSeenAt: seen.success ? seen.data : created.success ? created.data : null,
    },
    shared: {
      timezone: sharedTz,
      defaultStages: sharedStages.success ? sharedStages.data : builtInDefaultStageList(),
    },
  };
}

/**
 * Applies a settings patch. Personal settings belong to the signed-in person and never to an API
 * key; shared settings belong to owners and admins, re-checked under lock inside the transaction.
 */
export async function updateSettings(ctx: Ctx, patch: SettingsPatch): Promise<Settings> {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".") || undefined;
    throw new ServiceError("invalid", issue?.message ?? "invalid settings", field ? { field } : undefined);
  }
  const personal: PersonalSettingsPatch = {};
  for (const [key, value] of Object.entries(parsed.data.personal ?? {})) {
    if (value !== undefined) Object.assign(personal, { [key]: value });
  }
  const shared: SharedSettingsPatch = {};
  for (const [key, value] of Object.entries(parsed.data.shared ?? {})) {
    if (value !== undefined) Object.assign(shared, { [key]: value });
  }
  const personalEntries = Object.entries(personal).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sharedEntries = Object.entries(shared).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!personalEntries.length && !sharedEntries.length) return await getSettings(ctx);
  if (personalEntries.length) {
    if (!ctx.userId || !ctx.role) {
      throw new ServiceError("forbidden", "Personal settings can only be changed by you");
    }
  }
  if (sharedEntries.length) {
    if (!ctx.userId || !ctx.role) {
      throw new ServiceError("forbidden", "Only owners and admins can change shared settings");
    }
  }
  const nowIso = ctx.now().toISOString();
  await tx(ctx, async (ctx) => {
    const userId = ctx.userId;
    if (!userId) throw new ServiceError("forbidden", "Only an account can change settings");
    // Lock the account row so a concurrent disable or demotion has committed before the check.
    const locked = await lockUsers(ctx.db, [userId]);
    const actor = locked.get(userId);
    if (!actor || actor.disabledAt !== null) {
      throw new ServiceError("forbidden", "Only an enabled account can change settings");
    }
    if (sharedEntries.length && !canManageMember(actor.role, "member")) {
      throw new ServiceError("forbidden", "Only owners and admins can change shared settings");
    }
    const hasTimezone = personal.timezone !== undefined;
    const hasTimeFormat = personal.timeFormat !== undefined;
    if (hasTimezone || hasTimeFormat) {
      let existing: { timezone: string; timeFormat: TimeFormat } | undefined;
      if (!hasTimezone || !hasTimeFormat) {
        [existing] = await ctx.db
          .select({ timezone: userSettings.timezone, timeFormat: userSettings.timeFormat })
          .from(userSettings)
          .where(eq(userSettings.userId, userId))
          .limit(1);
      }
      const timezone = personal.timezone ?? existing?.timezone ?? (await getSharedSettings(ctx.db)).timezone;
      const timeFormat = personal.timeFormat ?? existing?.timeFormat ?? "auto";
      await ctx.db
        .insert(userSettings)
        .values({ userId, timezone, timeFormat, updatedAt: nowIso })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { timezone, timeFormat, updatedAt: nowIso },
        });
    }
    if (personal.defaultBoardId !== undefined) {
      await writeDefaultBoard(ctx, personal.defaultBoardId);
    }
    for (const [key, value] of sharedEntries) {
      const encoded = JSON.stringify(value);
      await ctx.db
        .insert(settings)
        .values({ key, value: encoded, updatedAt: nowIso })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: encoded, updatedAt: nowIso },
        });
    }
  });
  return await getSettings(ctx);
}
