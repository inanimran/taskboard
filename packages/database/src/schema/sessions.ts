import { index, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns";
import { users } from "./users";

export const sessions = t(
  "sessions",
  {
    /** SHA-256 hex digest of the session token; the token itself is never stored. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: text("expires_at").notNull(),
    createdAt: createdAt(),
    lastSeenAt: text("last_seen_at"),
  },
  (tbl) => [index("sessions_user_idx").on(tbl.userId), index("sessions_expires_at_idx").on(tbl.expiresAt)],
);
