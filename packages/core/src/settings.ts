import type { Db } from "@taskboard/database";
import { settings, taskActivity } from "@taskboard/database/schema";
import type { UserRole } from "@taskboard/platform";
import { canManageMember, lockUsers } from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { desc, eq, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { BUILT_IN_DEFAULT_STAGES, DEFAULT_STAGES_MAX, type DefaultStage, STAGE_NAME_MAX } from "./constants";
import { colorSchema } from "./inputs";
import { memberRole } from "./services/memberRole";
import { canonicalTimezone, isValidTimezone, TIME_FORMATS, type TimeFormat } from "./time";

function defaultTimezone(): string {
  const envTz = process.env.TZ?.trim();
  return envTz && isValidTimezone(envTz) ? canonicalTimezone(envTz) : "UTC";
}

const timezoneField = z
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

export const settingsSchema = z.object({
  timezone: timezoneField.default(() => defaultTimezone()),
  timeFormat: timeFormatField.default("auto"),
  /** When the owner last marked agent changes seen; null only before the first initialisation. */
  agentSeenAt: timestampField.nullable().default(null),
  /** The stages a board gets when it is created without its own. */
  defaultStages: defaultStagesField.default(builtInDefaultStages),
});

const settingsPatchSchema = z
  .object({
    timezone: timezoneField.optional(),
    timeFormat: timeFormatField.optional(),
    defaultStages: defaultStagesField.optional(),
  })
  .strict();

export type Settings = z.infer<typeof settingsSchema>;
export type SettingsPatch = z.input<typeof settingsPatchSchema>;

async function readStored(db: Db, keys?: string[]): Promise<Map<string, unknown>> {
  const stored = new Map<string, unknown>();
  const query = db.select().from(settings);
  const rows = keys ? await query.where(inArray(settings.key, keys)) : await query;
  for (const row of rows) {
    try {
      stored.set(row.key, JSON.parse(row.value) as unknown);
    } catch {
      // A corrupted row falls back to its default rather than breaking settings reads.
    }
  }
  return stored;
}

/** All settings with defaults for keys that are missing or no longer valid. */
export async function getSettings(db: Db): Promise<Settings> {
  const stored = await readStored(db);
  const timezone = timezoneField.safeParse(stored.get("timezone"));
  const timeFormat = timeFormatField.safeParse(stored.get("timeFormat"));
  const agentSeenAt = timestampField.safeParse(stored.get("agentSeenAt"));
  const defaultStages = defaultStagesField.safeParse(stored.get("defaultStages"));
  return {
    timezone: timezone.success ? timezone.data : defaultTimezone(),
    timeFormat: timeFormat.success ? (timeFormat.data as TimeFormat) : "auto",
    agentSeenAt: agentSeenAt.success ? agentSeenAt.data : null,
    defaultStages: defaultStages.success ? defaultStages.data : builtInDefaultStages(),
  };
}

export const AGENT_SEEN_AT_KEY = "agentSeenAt";
const AGENT_SEEN_EVENT_KEY = "agentSeenEventId";
const AGENT_SEEN_ROW_KEY = "agentSeenRowId";

export type AgentSeenCursor = { at: string; eventId: string | null; rowId: number | null };

/** The stored agent seen cursor, or null when it has not been initialised yet. */
export async function getAgentSeenCursor(db: Db): Promise<AgentSeenCursor | null> {
  const stored = await readStored(db, [AGENT_SEEN_AT_KEY, AGENT_SEEN_EVENT_KEY, AGENT_SEEN_ROW_KEY]);
  const at = timestampField.safeParse(stored.get(AGENT_SEEN_AT_KEY));
  if (!at.success) return null;
  const rawEvent = stored.get(AGENT_SEEN_EVENT_KEY);
  const eventId =
    typeof rawEvent === "string" && rawEvent.length >= 1 && rawEvent.length <= 64 ? rawEvent : null;
  const rawRow = stored.get(AGENT_SEEN_ROW_KEY);
  const rowId = typeof rawRow === "number" && Number.isInteger(rawRow) && rawRow >= 0 ? rawRow : null;
  return { at: at.data, eventId, rowId };
}

async function writeSettingRaw(db: Db, key: string, encoded: string, updatedAt: string): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value: encoded, updatedAt })
    .onConflictDoUpdate({ target: settings.key, set: { value: encoded, updatedAt } });
}

/**
 * Initialises the agent seen marker on a first start or after upgrading an existing database, so
 * activity already in the log counts as seen. Does nothing when a valid marker is stored.
 */
export async function ensureAgentSeenAt(db: Db, nowIso: string): Promise<string> {
  const at = timestampField.parse(nowIso);
  return await db.transaction(async (txDb) => {
    const target = txDb as unknown as Db;
    const existing = await getAgentSeenCursor(target);
    if (existing) return existing.at;
    const [latest] = await target
      .select({ seq: taskActivity.seq })
      .from(taskActivity)
      .where(lte(taskActivity.at, at))
      .orderBy(desc(taskActivity.at), desc(taskActivity.seq))
      .limit(1);
    const rowId = Number(latest?.seq ?? 0);
    const inserted = await txDb
      .insert(settings)
      .values({ key: AGENT_SEEN_AT_KEY, value: JSON.stringify(at), updatedAt: at })
      .onConflictDoNothing()
      .returning({ key: settings.key });
    if (!inserted.length) {
      const raced = await getAgentSeenCursor(target);
      if (raced) return raced.at;
      // The stored value was corrupt; replace it so the marker is valid again.
      await txDb
        .update(settings)
        .set({ value: JSON.stringify(at), updatedAt: at })
        .where(eq(settings.key, AGENT_SEEN_AT_KEY));
    }
    await writeSettingRaw(target, AGENT_SEEN_ROW_KEY, JSON.stringify(rowId), at);
    await txDb.delete(settings).where(eq(settings.key, AGENT_SEEN_EVENT_KEY));
    return at;
  });
}

/** Stores the agent seen marker; eventId is the optional tie-breaker for same-millisecond events. */
export async function storeAgentSeenCursor(
  db: Db,
  cursor: AgentSeenCursor,
  updatedAtIso: string,
): Promise<void> {
  const at = timestampField.parse(cursor.at);
  await db.transaction(async (txDb) => {
    const target = txDb as unknown as Db;
    await writeSettingRaw(target, AGENT_SEEN_AT_KEY, JSON.stringify(at), updatedAtIso);
    if (cursor.eventId) {
      await writeSettingRaw(target, AGENT_SEEN_EVENT_KEY, JSON.stringify(cursor.eventId), updatedAtIso);
    } else {
      await txDb.delete(settings).where(eq(settings.key, AGENT_SEEN_EVENT_KEY));
    }
    if (cursor.rowId !== null) {
      await writeSettingRaw(target, AGENT_SEEN_ROW_KEY, JSON.stringify(cursor.rowId), updatedAtIso);
    } else {
      await txDb.delete(settings).where(eq(settings.key, AGENT_SEEN_ROW_KEY));
    }
  });
}

export type SettingsActor = UserRole | null | { userId?: string | null; role?: UserRole | null };

/** Validates a patch and stores each provided value as JSON. Returns the resulting settings. */
export async function updateSettings(
  db: Db,
  patch: SettingsPatch,
  now: Date | (() => Date) = new Date(),
  actor: SettingsActor = null,
): Promise<Settings> {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".") || undefined;
    throw new ServiceError("invalid", issue?.message ?? "invalid settings", field ? { field } : undefined);
  }
  const actorRole = actor && typeof actor === "object" ? (actor.role ?? null) : actor;
  const actorId = actor && typeof actor === "object" ? (actor.userId ?? null) : null;
  if (parsed.data.defaultStages !== undefined && !canManageMember(actorRole, "member")) {
    throw new ServiceError("forbidden", "Only owners and admins can change default stages");
  }

  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) entries.push([key, value]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const nowIso = (typeof now === "function" ? now() : now).toISOString();
  if (entries.length > 0) {
    await db.transaction(async (tx) => {
      const txDb = tx as unknown as Db;
      if (actorId !== null) {
        // Lock the account row so a concurrent disable or demotion has committed before the check.
        await lockUsers(txDb, [actorId]);
        const role = await memberRole({ db: txDb }, actorId);
        if (role === null) {
          throw new ServiceError("forbidden", "Only an enabled account can change settings");
        }
        if (parsed.data.defaultStages !== undefined && !canManageMember(role, "member")) {
          throw new ServiceError("forbidden", "Only owners and admins can change default stages");
        }
      }
      for (const [key, value] of entries) {
        const encoded = JSON.stringify(value);
        await tx
          .insert(settings)
          .values({ key, value: encoded, updatedAt: nowIso })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: encoded, updatedAt: nowIso },
          });
      }
    });
  }

  return getSettings(db);
}
