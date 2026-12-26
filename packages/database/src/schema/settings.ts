import { sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { updatedAt } from "./columns";

/** App-level settings, e.g. timezone. `value` is JSON-encoded. */
export const settings = t("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: updatedAt(),
});
