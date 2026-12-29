import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  primaryKey,
  pgTable as t,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { timestamp } from "./columns";
import { type UserRole, users } from "./users";
import { workspaces } from "./workspaces";

/** Who is in a workspace, with their role, default board and how far they have seen agent changes. */
export const workspaceMembers = t(
  "workspace_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<UserRole>().notNull().default("member"),
    defaultBoardId: text("default_board_id"),
    agentSeenAt: timestamp("agent_seen_at"),
    agentSeenSeq: bigint("agent_seen_seq", { mode: "number" }),
    joinedAt: timestamp("joined_at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.userId] }),
    /** The migration narrows this to `SET NULL (default_board_id)`, which drizzle cannot express. */
    foreignKey({
      name: "workspace_members_default_board_fk",
      columns: [tbl.workspaceId, tbl.defaultBoardId],
      foreignColumns: [boards.workspaceId, boards.id],
    }).onDelete("set null"),
    check("workspace_members_role_check", sql`${tbl.role} in ('owner', 'admin', 'member')`),
    uniqueIndex("workspace_members_owner_unique").on(tbl.workspaceId).where(sql`${tbl.role} = 'owner'`),
    index("workspace_members_user_idx").on(tbl.userId, tbl.joinedAt),
  ],
);
