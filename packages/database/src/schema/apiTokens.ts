import { sql } from "drizzle-orm";
import { index, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./columns";
import { users } from "./users";

export const apiTokens = t(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    /** SHA-256 hex digest of the token; the token itself is shown once and never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    /** First 8 characters of the token, for display in the UI. */
    prefix: text("prefix").notNull(),
    lastUsedAt: timestamp("last_used_at"),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at"),
  },
  (tbl) => [
    index("api_tokens_user_idx").on(tbl.userId),
    uniqueIndex("api_tokens_active_name_unique")
      .on(tbl.userId, tbl.name)
      .where(sql`${tbl.revokedAt} is null`),
  ],
);
