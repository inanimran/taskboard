import { sql } from "drizzle-orm";
import { foreignKey, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { timestamp } from "./columns";
import { workspaceId } from "./workspaceId";
import { workspaceMembers } from "./workspaceMembers";

/** Which boards one person has starred; each person's stars are their own. */
export const userBoardStars = t(
  "user_board_stars",
  {
    workspaceId: workspaceId(),
    userId: text("user_id").notNull(),
    boardId: text("board_id").notNull(),
    starredAt: timestamp("starred_at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.userId, tbl.boardId] }),
    foreignKey({
      name: "user_board_stars_member_fk",
      columns: [tbl.workspaceId, tbl.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "user_board_stars_board_fk",
      columns: [tbl.workspaceId, tbl.boardId],
      foreignColumns: [boards.workspaceId, boards.id],
    }).onDelete("cascade"),
    index("user_board_stars_board_idx").on(tbl.workspaceId, tbl.boardId),
  ],
);
