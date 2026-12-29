import type { Db } from "@taskboard/database";
import { userSettings } from "@taskboard/database/schema";
import { lockUsers } from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { sharedTimezoneOf } from "./accountState";
import { timezoneSchema } from "./sharedSettings";
import { TIME_FORMATS, type TimeFormat } from "./time";
import { serverDb } from "./workspaceDb";

/** How one person sees days and times, the same in every workspace; it works without one too. */
export type OwnSettings = { timezone: string; timeFormat: TimeFormat };

export const ownSettingsPatchSchema = z
  .object({ timezone: timezoneSchema.optional(), timeFormat: z.enum(TIME_FORMATS).optional() })
  .strict();
export type OwnSettingsPatch = z.input<typeof ownSettingsPatchSchema>;

export async function getOwnSettings(db: Db, userId: string): Promise<OwnSettings> {
  const [row] = await serverDb(db)
    .select({ timezone: userSettings.timezone, timeFormat: userSettings.timeFormat })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  const format = z.enum(TIME_FORMATS).safeParse(row?.timeFormat);
  return { timezone: sharedTimezoneOf(row?.timezone), timeFormat: format.success ? format.data : "auto" };
}

/** Changes a person's own settings; the caller has checked that it is them. */
export async function updateOwnSettings(
  db: Db,
  userId: string,
  patch: OwnSettingsPatch,
  now: Date,
): Promise<OwnSettings> {
  const parsed = ownSettingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    throw new ServiceError("invalid", parsed.error.issues[0]?.message ?? "invalid settings");
  }
  return await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    // The account stays locked, so two changes at once keep both and a disabled one changes nothing.
    const account = (await lockUsers(tx, [userId])).get(userId);
    if (!account || account.disabledAt !== null) {
      throw new ServiceError("forbidden", "Only an enabled account can change settings");
    }
    const next = { ...(await getOwnSettings(tx, userId)) };
    if (parsed.data.timezone !== undefined) next.timezone = parsed.data.timezone;
    if (parsed.data.timeFormat !== undefined) next.timeFormat = parsed.data.timeFormat;
    const values = { ...next, updatedAt: now.toISOString() };
    await serverDb(tx)
      .insert(userSettings)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: userSettings.userId, set: values });
    return next;
  });
}
