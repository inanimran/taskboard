import type { Db } from "@taskboard/database";
import { ONLY_WORKSPACE_ID, workspaces } from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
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

export type SharedSettings = {
  timezone: string;
  defaultStages: DefaultStage[];
};

/** The shared settings from the workspace's stored values; anything missing or invalid gets its default. */
export function sharedSettingsOf(stored: { timezone?: unknown; defaultStages?: unknown }): SharedSettings {
  const timezone = timezoneSchema.safeParse(stored.timezone);
  const defaultStages = defaultStagesField.safeParse(stored.defaultStages);
  return {
    timezone: timezone.success ? timezone.data : defaultTimezone(),
    defaultStages: defaultStages.success ? defaultStages.data : builtInDefaultStages(),
  };
}

/** The settings shared by everybody: the shared time zone and the stages new boards start with. */
export async function getSharedSettings(db: Db): Promise<SharedSettings> {
  const [stored] = await db
    .select({ timezone: workspaces.timezone, defaultStages: workspaces.defaultStages })
    .from(workspaces)
    .where(eq(workspaces.id, ONLY_WORKSPACE_ID))
    .limit(1);
  return sharedSettingsOf(stored ?? {});
}
