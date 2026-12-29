import { sql } from "drizzle-orm";
import { check, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./columns";
import { type UserRole, users } from "./users";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

/** Links into a workspace, for a new person or for somebody who already has an account. */
export const workspaceInvites = t(
  "workspace_invites",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    /** SHA-256 hex digest of the link token; the token itself is shown once and never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    /** The role in the workspace of whoever uses the link. */
    role: text("role").$type<UserRole>().notNull(),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    usedByUserId: text("used_by_user_id").references(() => users.id),
    revokedAt: timestamp("revoked_at"),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    check("workspace_invites_role_check", sql`${tbl.role} in ('admin', 'member')`),
    check("workspace_invites_used_or_revoked_check", sql`${tbl.usedAt} is null or ${tbl.revokedAt} is null`),
    check("workspace_invites_used_by_check", sql`(${tbl.usedAt} is null) = (${tbl.usedByUserId} is null)`),
    index("workspace_invites_created_by_open_idx")
      .on(tbl.workspaceId, tbl.createdByUserId)
      .where(sql`${tbl.usedAt} is null and ${tbl.revokedAt} is null`),
  ],
);
