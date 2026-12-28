import { sql } from "drizzle-orm";
import { index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { timestamp } from "./columns";
import { users } from "./users";

/** Which boards one person has starred; each person's stars are their own. */
export const userBoardStars = t(
  "user_board_stars",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    starredAt: timestamp("starred_at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.userId, tbl.boardId] }),
    index("user_board_stars_board_idx").on(tbl.boardId),
  ],
);
