import { sql } from "drizzle-orm";
import { check, pgTable as t, text } from "drizzle-orm/pg-core";
import { updatedAt } from "./columns";
import { users } from "./users";

export type TimeFormat = "auto" | "12h" | "24h";

/** One person's own settings, such as the time zone their days are laid out in. */
export const userSettings = t(
  "user_settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    timezone: text("timezone").notNull(),
    timeFormat: text("time_format").$type<TimeFormat>().notNull().default("auto"),
    updatedAt: updatedAt(),
  },
  (tbl) => [check("user_settings_time_format_check", sql`${tbl.timeFormat} in ('auto', '12h', '24h')`)],
);
