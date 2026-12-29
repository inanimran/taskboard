import { sql } from "drizzle-orm";
import { index, primaryKey, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./columns";
import { users } from "./users";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

export const apiTokens = t(
  "api_tokens",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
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
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    index("api_tokens_user_idx").on(tbl.workspaceId, tbl.userId, tbl.createdAt.desc().nullsFirst()),
    uniqueIndex("api_tokens_active_name_unique")
      .on(tbl.workspaceId, tbl.userId, tbl.name)
      .where(sql`${tbl.revokedAt} is null`),
  ],
);
