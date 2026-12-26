import type { Db } from "@taskboard/database";
import { settings } from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { BUILT_IN_DEFAULT_STAGES, DEFAULT_STAGES_MAX, type DefaultStage, STAGE_NAME_MAX } from "./constants";
import { canonicalTimezone, isValidTimezone, TIME_FORMATS, type TimeFormat } from "./time";

function defaultTimezone(): string {
  const envTz = process.env.TZ?.trim();
  return envTz && isValidTimezone(envTz) ? canonicalTimezone(envTz) : "UTC";
}

const timezoneField = z
  .string()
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
        name: z.string().trim().min(1, "A stage needs a name").max(STAGE_NAME_MAX, "Stage name is too long"),
        color: z
          .string()
          .max(32)
          .nullable()
          .transform((value) => value?.trim() || null),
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

function readStored(db: Db): Map<string, unknown> {
  const stored = new Map<string, unknown>();
  for (const row of db.select().from(settings).all()) {
    try {
      stored.set(row.key, JSON.parse(row.value) as unknown);
    } catch {
      // A corrupted row falls back to its default rather than breaking settings reads.
    }
  }
  return stored;
}

/** All settings with defaults for keys that are missing or no longer valid. */
export function getSettings(db: Db): Settings {
  const stored = readStored(db);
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

const AGENT_SEEN_AT_KEY = "agentSeenAt";
const AGENT_SEEN_EVENT_KEY = "agentSeenEventId";
const AGENT_SEEN_ROW_KEY = "agentSeenRowId";

export type AgentSeenCursor = { at: string; eventId: string | null; rowId: number | null };

/** The stored agent seen cursor, or null when it has not been initialised yet. */
export function getAgentSeenCursor(db: Db): AgentSeenCursor | null {
  const stored = readStored(db);
  const at = timestampField.safeParse(stored.get(AGENT_SEEN_AT_KEY));
  if (!at.success) return null;
  const rawEvent = stored.get(AGENT_SEEN_EVENT_KEY);
  const eventId =
    typeof rawEvent === "string" && rawEvent.length >= 1 && rawEvent.length <= 64 ? rawEvent : null;
  const rawRow = stored.get(AGENT_SEEN_ROW_KEY);
  const rowId = typeof rawRow === "number" && Number.isInteger(rawRow) && rawRow >= 0 ? rawRow : null;
  return { at: at.data, eventId, rowId };
}

function writeSettingRaw(db: Db, key: string, encoded: string, updatedAt: string): void {
  db.insert(settings)
    .values({ key, value: encoded, updatedAt })
    .onConflictDoUpdate({ target: settings.key, set: { value: encoded, updatedAt } })
    .run();
}

/**
 * Initialises the agent seen marker on a first start or after upgrading an existing database, so
 * activity already in the log counts as seen. Does nothing when a valid marker is stored.
 */
export function ensureAgentSeenAt(db: Db, nowIso: string): string {
  const existing = getAgentSeenCursor(db);
  if (existing) return existing.at;
  const at = timestampField.parse(nowIso);
  const rowId = Number(
    db.get<{ n: number }>(sql`select coalesce(max(rowid), 0) as n from task_activity`)?.n ?? 0,
  );
  db.transaction((txDb) => {
    const target = txDb as unknown as Db;
    writeSettingRaw(target, AGENT_SEEN_AT_KEY, JSON.stringify(at), at);
    writeSettingRaw(target, AGENT_SEEN_ROW_KEY, JSON.stringify(rowId), at);
    txDb.delete(settings).where(eq(settings.key, AGENT_SEEN_EVENT_KEY)).run();
  });
  return at;
}

/** Stores the agent seen marker; eventId is the optional tie-breaker for same-millisecond events. */
export function storeAgentSeenCursor(db: Db, cursor: AgentSeenCursor, updatedAtIso: string): void {
  const at = timestampField.parse(cursor.at);
  db.transaction((txDb) => {
    const target = txDb as unknown as Db;
    writeSettingRaw(target, AGENT_SEEN_AT_KEY, JSON.stringify(at), updatedAtIso);
    if (cursor.eventId) {
      writeSettingRaw(target, AGENT_SEEN_EVENT_KEY, JSON.stringify(cursor.eventId), updatedAtIso);
    } else {
      txDb.delete(settings).where(eq(settings.key, AGENT_SEEN_EVENT_KEY)).run();
    }
    if (cursor.rowId !== null) {
      writeSettingRaw(target, AGENT_SEEN_ROW_KEY, JSON.stringify(cursor.rowId), updatedAtIso);
    } else {
      txDb.delete(settings).where(eq(settings.key, AGENT_SEEN_ROW_KEY)).run();
    }
  });
}

/** Validates a patch and stores each provided value as JSON. Returns the resulting settings. */
export function updateSettings(
  db: Db,
  patch: SettingsPatch,
  now: Date | (() => Date) = new Date(),
): Settings {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".") || undefined;
    throw new ServiceError("invalid", issue?.message ?? "invalid settings", field ? { field } : undefined);
  }

  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) entries.push([key, value]);
  }
  const nowIso = (typeof now === "function" ? now() : now).toISOString();
  if (entries.length > 0) {
    db.transaction((tx) => {
      for (const [key, value] of entries) {
        const encoded = JSON.stringify(value);
        tx.insert(settings)
          .values({ key, value: encoded, updatedAt: nowIso })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: encoded, updatedAt: nowIso },
          })
          .run();
      }
    });
  }

  return getSettings(db);
}
