import { sql } from "drizzle-orm";
import { check, index, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./columns";
import { users } from "./users";

/** Links with which one person sets a new password; made by who manages the account on the server. */
export const passwordResetLinks = t(
  "password_reset_links",
  {
    id: text("id").primaryKey(),
    /** SHA-256 hex digest of the link token; the token itself is shown once and never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    revokedAt: timestamp("revoked_at"),
  },
  (tbl) => [
    check(
      "password_reset_links_used_or_revoked_check",
      sql`${tbl.usedAt} is null or ${tbl.revokedAt} is null`,
    ),
    index("password_reset_links_user_open_idx")
      .on(tbl.userId)
      .where(sql`${tbl.usedAt} is null and ${tbl.revokedAt} is null`),
    index("password_reset_links_created_by_open_idx")
      .on(tbl.createdByUserId)
      .where(sql`${tbl.usedAt} is null and ${tbl.revokedAt} is null`),
  ],
);
