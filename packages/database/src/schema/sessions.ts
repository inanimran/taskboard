import { index, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./columns";
import { users } from "./users";

export const sessions = t(
  "sessions",
  {
    /** SHA-256 hex digest of the session token; the token itself is never stored. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at"),
  },
  (tbl) => [index("sessions_user_idx").on(tbl.userId), index("sessions_expires_at_idx").on(tbl.expiresAt)],
);
