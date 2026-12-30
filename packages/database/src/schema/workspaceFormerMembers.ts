import { sql } from "drizzle-orm";
import { primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { timestamp } from "./columns";
import { users } from "./users";
import { workspaces } from "./workspaces";

/**
 * Who left a workspace, under the name they had then. The workspace keeps naming them that way in
 * tasks and history; what they call themselves later is no longer its business.
 */
export const workspaceFormerMembers = t(
  "workspace_former_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    username: text("username").notNull(),
    leftAt: timestamp("left_at").notNull().default(sql`now()`),
  },
  (tbl) => [primaryKey({ columns: [tbl.workspaceId, tbl.userId] })],
);
