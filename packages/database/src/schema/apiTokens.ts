import { sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns";

export const apiTokens = t("api_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** SHA-256 hex digest of the token; the token itself is shown once and never stored. */
  tokenHash: text("token_hash").notNull().unique(),
  /** First 8 characters of the token, for display in the UI. */
  prefix: text("prefix").notNull(),
  lastUsedAt: text("last_used_at"),
  createdAt: createdAt(),
  revokedAt: text("revoked_at"),
});
