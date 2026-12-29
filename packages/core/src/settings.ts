import { ONLY_WORKSPACE_ID, userSettings, workspaces } from "@taskboard/database/schema";
import { canManageMember, lockUsers } from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type Ctx, tx } from "./ctx";
import { defaultBoardIdSql } from "./services/boardDefaults";
import { writeDefaultBoard } from "./services/boards";
import {
  defaultStagesField,
  getSharedSettings,
  type SharedSettings,
  sharedSettingsOf,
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
    shared_stages: unknown;
    timezone: string | null;
    time_format: string | null;
    agent_seen_at: string | null;
    user_created_at: string | null;
    default_board_id: string | null;
  }>(sql`
    select
      w.timezone as shared_timezone,
      w.default_stages as shared_stages,
      us.timezone as timezone,
      us.time_format as time_format,
      to_char(m.agent_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as agent_seen_at,
      to_char((select created_at from users where id = ${ctx.userId ?? ""}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as user_created_at,
      ${defaultBoardIdSql(ctx.userId)} as default_board_id
    from (select 1) x
    left join user_settings us on us.user_id = ${ctx.userId ?? ""}
    left join workspaces w on w.id = ${ONLY_WORKSPACE_ID}
    left join workspace_members m on m.workspace_id = w.id and m.user_id = ${ctx.userId ?? ""}
  `);
  const row = result.rows[0];
  const shared = sharedSettingsOf({ timezone: row?.shared_timezone, defaultStages: row?.shared_stages });
  const timezone = timezoneSchema.safeParse(row?.timezone ?? undefined);
  const format = timeFormatField.safeParse(row?.time_format);
  const seen = timestampField.safeParse(row?.agent_seen_at ?? undefined);
  const created = timestampField.safeParse(row?.user_created_at ?? undefined);
  return {
    personal: {
      timezone: timezone.success ? timezone.data : shared.timezone,
      timeFormat: format.success ? format.data : "auto",
      defaultBoardId: row?.default_board_id ?? null,
      agentSeenAt: seen.success ? seen.data : created.success ? created.data : null,
    },
    shared,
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
  const changesPersonal = Object.keys(personal).length > 0;
  const changesShared = Object.keys(shared).length > 0;
  if (!changesPersonal && !changesShared) return await getSettings(ctx);
  if (changesPersonal) {
    if (!ctx.userId || !ctx.role) {
      throw new ServiceError("forbidden", "Personal settings can only be changed by you");
    }
  }
  if (changesShared) {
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
    if (changesShared && !canManageMember(actor.role, "member")) {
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
    if (changesShared) {
      await ctx.db
        .update(workspaces)
        .set({ ...shared, updatedAt: nowIso })
        .where(eq(workspaces.id, ONLY_WORKSPACE_ID));
    }
  });
  return await getSettings(ctx);
}
