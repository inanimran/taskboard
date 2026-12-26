import { sql } from "drizzle-orm";
import { index, integer, sqliteTable as t, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { boards } from "./boards";
import { createdAt, updatedAt } from "./columns";

export const labels = t(
  "labels",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("labels_board_idx").on(tbl.boardId, tbl.position),
    /** Label names are unique per board, ignoring case. */
    uniqueIndex("labels_board_name_unique").on(tbl.boardId, sql`lower(${tbl.name})`),
  ],
);
