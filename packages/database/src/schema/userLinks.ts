import { sql } from "drizzle-orm";
import { check, index, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./timestamps";
import { type UserRole, users } from "./users";

export type UserLinkKind = "invite" | "reset";

export const userLinks = t(
  "user_links",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<UserLinkKind>().notNull(),
    /** SHA-256 hex digest of the link token; the token itself is shown once and never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    /** Role for an invite link; null for a reset link. */
    role: text("role").$type<UserRole>(),
    /** Whose password a reset link changes; null for an invite link. */
    userId: text("user_id").references(() => users.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    revokedAt: timestamp("revoked_at"),
  },
  (tbl) => [
    check("user_links_kind_check", sql`${tbl.kind} in ('invite', 'reset')`),
    check("user_links_role_check", sql`${tbl.role} is null or ${tbl.role} in ('admin', 'member')`),
    check(
      "user_links_shape_check",
      sql`(${tbl.kind} = 'invite' and ${tbl.role} is not null and ${tbl.userId} is null) or (${tbl.kind} = 'reset' and ${tbl.role} is null and ${tbl.userId} is not null)`,
    ),
    check("user_links_used_or_revoked_check", sql`${tbl.usedAt} is null or ${tbl.revokedAt} is null`),
    index("user_links_created_by_open_idx")
      .on(tbl.createdByUserId)
      .where(sql`${tbl.usedAt} is null and ${tbl.revokedAt} is null`),
    index("user_links_user_id_open_idx")
      .on(tbl.userId)
      .where(sql`${tbl.usedAt} is null and ${tbl.revokedAt} is null`),
  ],
);
