import type { Db } from "@taskboard/database";
import { boards, settings, userSettings, userWorkspaceState } from "@taskboard/database/schema";
import { canManageMember, lockUsers } from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { BUILT_IN_DEFAULT_STAGES, DEFAULT_STAGES_MAX, type DefaultStage, STAGE_NAME_MAX } from "./constants";
import { type Ctx, tx } from "./ctx";
import { colorSchema } from "./inputs";
import { defaultBoardIdSql } from "./services/boardDefaults";
import { canonicalTimezone, isValidTimezone, TIME_FORMATS, type TimeFormat } from "./time";

function defaultTimezone(): string {
  const envTz = process.env.TZ?.trim();
  return envTz && isValidTimezone(envTz) ? canonicalTimezone(envTz) : "UTC";
}

export const timezoneSchema = z
  .string()
  .trim()
  .min(1, "Unknown timezone")
  .max(64, "Unknown timezone")
  .refine(isValidTimezone, "Unknown timezone")
  .transform(canonicalTimezone);

const timestampField = z
  .string()
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid timestamp")
  .transform((value) => new Date(value).toISOString());

const timeFormatField = z.enum(TIME_FORMATS);

const builtInDefaultStages = (): DefaultStage[] => BUILT_IN_DEFAULT_STAGES.map((stage) => ({ ...stage }));

/** Names may repeat, as they may on a board. */
const defaultStagesField = z
  .array(
    z
      .object({
        name: z
          .string()
          .trim()
          .min(1, "A stage needs a name")
          .max(STAGE_NAME_MAX, "Stage name is too long")
          .refine((value) => !value.includes("\u0000"), "Text must not contain NUL characters"),
        color: colorSchema.nullable().transform((value) => value?.trim() || null),
      })
      .strict(),
  )
  .min(1, "A board needs at least one stage")
  .max(DEFAULT_STAGES_MAX, `A board can start with at most ${DEFAULT_STAGES_MAX} stages`);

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

export type SharedSettings = {
  timezone: string;
  defaultStages: DefaultStage[];
};

export type Settings = {
  personal: PersonalSettings;
  shared: SharedSettings;
};

export type PersonalSettingsPatch = z.infer<typeof personalPatchSchema>;
export type SharedSettingsPatch = z.infer<typeof sharedPatchSchema>;
export type SettingsPatch = z.input<typeof settingsPatchSchema>;

function decodeStored(raw: unknown): unknown {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function parseSharedTimezone(raw: unknown): string {
  const stored = timezoneSchema.safeParse(decodeStored(raw));
  return stored.success ? stored.data : defaultTimezone();
}

async function readStored(db: Db, keys: string[]): Promise<Map<string, unknown>> {
  const stored = new Map<string, unknown>();
  const rows = await db.select().from(settings).where(inArray(settings.key, keys));
  for (const row of rows) {
    const value = decodeStored(row.value);
    if (value !== undefined) stored.set(row.key, value);
  }
  return stored;
}

/** The settings shared by everybody: the shared time zone and the stages new boards start with. */
export async function getSharedSettings(db: Db): Promise<SharedSettings> {
  const stored = await readStored(db, ["timezone", "defaultStages"]);
  const timezone = timezoneSchema.safeParse(stored.get("timezone"));
  const defaultStages = defaultStagesField.safeParse(stored.get("defaultStages"));
  return {
    timezone: timezone.success ? timezone.data : defaultTimezone(),
    defaultStages: defaultStages.success ? defaultStages.data : builtInDefaultStages(),
  };
}

/** One person's settings, with the effective default board and seen time. */
export async function getPersonalSettings(ctx: Ctx): Promise<PersonalSettings> {
  const result = await ctx.db.execute<{
    timezone: string | null;
    time_format: string | null;
    agent_seen_at: string | null;
    shared_raw: string | null;
    default_board_id: string | null;
  }>(sql`
    select
      us.timezone as timezone,
      us.time_format as time_format,
      to_char(ws.agent_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as agent_seen_at,
      (select value from settings where key = 'timezone') as shared_raw,
      ${defaultBoardIdSql(ctx.userId)} as default_board_id
    from (select 1) x
    left join user_settings us on us.user_id = ${ctx.userId ?? ""}
    left join user_workspace_state ws on ws.user_id = ${ctx.userId ?? ""}
  `);
  const row = result.rows[0];
  const shared = parseSharedTimezone(row?.shared_raw ?? null);
  const timezone = timezoneSchema.safeParse(row?.timezone);
  const format = timeFormatField.safeParse(row?.time_format);
  const seen = timestampField.safeParse(row?.agent_seen_at ?? undefined);
  return {
    timezone: timezone.success ? timezone.data : shared,
    timeFormat: format.success ? format.data : "auto",
    defaultBoardId: row?.default_board_id ?? null,
    agentSeenAt: seen.success ? seen.data : null,
  };
}

/** All settings: the caller's personal ones and the shared ones, in one query. */
export async function getSettings(ctx: Ctx): Promise<Settings> {
  const result = await ctx.db.execute<{
    shared_timezone: string | null;
    shared_stages: string | null;
    timezone: string | null;
    time_format: string | null;
    agent_seen_at: string | null;
    default_board_id: string | null;
  }>(sql`
    select
      (select value from settings where key = 'timezone') as shared_timezone,
      (select value from settings where key = 'defaultStages') as shared_stages,
      us.timezone as timezone,
      us.time_format as time_format,
      to_char(ws.agent_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as agent_seen_at,
      ${defaultBoardIdSql(ctx.userId)} as default_board_id
    from (select 1) x
    left join user_settings us on us.user_id = ${ctx.userId ?? ""}
    left join user_workspace_state ws on ws.user_id = ${ctx.userId ?? ""}
  `);
  const row = result.rows[0];
  const sharedTz = parseSharedTimezone(row?.shared_timezone ?? null);
  const sharedStages = defaultStagesField.safeParse(decodeStored(row?.shared_stages));
  const timezone = timezoneSchema.safeParse(row?.timezone ?? undefined);
  const format = timeFormatField.safeParse(row?.time_format);
  const seen = timestampField.safeParse(row?.agent_seen_at ?? undefined);
  return {
    personal: {
      timezone: timezone.success ? timezone.data : sharedTz,
      timeFormat: format.success ? format.data : "auto",
      defaultBoardId: row?.default_board_id ?? null,
      agentSeenAt: seen.success ? seen.data : null,
    },
    shared: {
      timezone: sharedTz,
      defaultStages: sharedStages.success ? sharedStages.data : builtInDefaultStages(),
    },
  };
}

/** The caller's time zone and the shared one, in one query, for building a request context. */
export async function loadCtxTimezones(
  db: Db,
  userId: string | null,
): Promise<{ tz: string; sharedTz: string }> {
  const result = await db.execute<{ personal: string | null; shared_raw: string | null }>(sql`
    select
      (select timezone from user_settings where user_id = ${userId ?? ""}) as personal,
      (select value from settings where key = 'timezone') as shared_raw
  `);
  const row = result.rows[0];
  const sharedTz = parseSharedTimezone(row?.shared_raw ?? null);
  const personal = timezoneSchema.safeParse(row?.personal ?? undefined);
  return { tz: personal.success ? personal.data : sharedTz, sharedTz };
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
    for (const [key, value] of personalEntries) {
      if (key === "defaultBoardId") {
        const boardId = value as string | null;
        if (boardId !== null) {
          const [board] = await ctx.db
            .select({ id: boards.id, archivedAt: boards.archivedAt })
            .from(boards)
            .where(and(eq(boards.id, boardId), isNull(boards.deletedAt)))
            .limit(1);
          if (!board) throw new ServiceError("not_found", "Board not found");
          if (board.archivedAt) {
            throw new ServiceError("invalid", "This board is archived; unarchive it first");
          }
        }
        await ctx.db
          .insert(userWorkspaceState)
          .values({ userId, defaultBoardId: boardId, updatedAt: nowIso })
          .onConflictDoUpdate({
            target: userWorkspaceState.userId,
            set: { defaultBoardId: boardId, updatedAt: nowIso },
          });
        continue;
      }
      const values: { timezone?: string; timeFormat?: TimeFormat; updatedAt: string } = { updatedAt: nowIso };
      if (key === "timezone") values.timezone = value as string;
      if (key === "timeFormat") values.timeFormat = value as TimeFormat;
      await ctx.db
        .insert(userSettings)
        .values({
          userId,
          timezone: values.timezone ?? defaultTimezone(),
          timeFormat: values.timeFormat ?? "auto",
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({ target: userSettings.userId, set: values });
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

export type AgentSeenCursor = { at: string; seq: number };

/** The caller's stored agent seen marker, or null when none has been stored. */
export async function getAgentSeenCursor(ctx: Ctx): Promise<AgentSeenCursor | null> {
  if (!ctx.userId) return null;
  const [row] = await ctx.db
    .select({ at: userWorkspaceState.agentSeenAt, seq: userWorkspaceState.agentSeenSeq })
    .from(userWorkspaceState)
    .where(eq(userWorkspaceState.userId, ctx.userId))
    .limit(1);
  if (!row?.at || row.seq === null) return null;
  const at = timestampField.safeParse(row.at);
  if (!at.success) return null;
  return { at: at.data, seq: Number(row.seq) };
}

/** Stores the caller's agent seen marker without touching their default board. */
export async function storeAgentSeenCursor(
  ctx: Ctx,
  cursor: AgentSeenCursor,
  updatedAtIso: string,
): Promise<void> {
  if (!ctx.userId) throw new ServiceError("forbidden", "An account is needed to mark changes seen");
  const at = timestampField.parse(cursor.at);
  const seq = Math.max(0, Math.floor(cursor.seq));
  await ctx.db
    .insert(userWorkspaceState)
    .values({ userId: ctx.userId, agentSeenAt: at, agentSeenSeq: seq, updatedAt: updatedAtIso })
    .onConflictDoUpdate({
      target: userWorkspaceState.userId,
      set: { agentSeenAt: at, agentSeenSeq: seq, updatedAt: updatedAtIso },
    });
}
