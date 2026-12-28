import type { Db } from "@taskboard/database";
import { settings } from "@taskboard/database/schema";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { decodeSettingValue, sharedTimezoneFromRaw } from "./accountState";
import { BUILT_IN_DEFAULT_STAGES, DEFAULT_STAGES_MAX, type DefaultStage, STAGE_NAME_MAX } from "./constants";
import { colorSchema } from "./inputs";
import { canonicalTimezone, isValidTimezone } from "./time";

const timezoneError = "Unknown timezone";

export const timezoneSchema = z
  .string()
  .trim()
  .min(1, timezoneError)
  .max(64, timezoneError)
  .refine(isValidTimezone, timezoneError)
  .transform(canonicalTimezone);

export function defaultTimezone(): string {
  const envTz = process.env.TZ?.trim();
  return envTz && isValidTimezone(envTz) ? canonicalTimezone(envTz) : "UTC";
}

const builtInDefaultStages = (): DefaultStage[] => BUILT_IN_DEFAULT_STAGES.map((stage) => ({ ...stage }));

/** Names may repeat, as they may on a board. */
export const defaultStagesField = z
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

export function builtInDefaultStageList(): DefaultStage[] {
  return builtInDefaultStages();
}

export type SharedSettings = {
  timezone: string;
  defaultStages: DefaultStage[];
};

/** The shared time zone from a raw stored settings value, falling back to TZ or UTC. */
export function parseSharedTimezone(raw: unknown): string {
  if (typeof raw === "string") {
    const parsed = timezoneSchema.safeParse(decodeSettingValue(raw));
    if (parsed.success) return parsed.data;
  }
  return sharedTimezoneFromRaw(null);
}

async function readStored(db: Db, keys: string[]): Promise<Map<string, unknown>> {
  const stored = new Map<string, unknown>();
  const rows = await db.select().from(settings).where(inArray(settings.key, keys));
  for (const row of rows) {
    const value = decodeSettingValue(row.value);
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
