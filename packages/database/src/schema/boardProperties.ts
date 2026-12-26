import { sql } from "drizzle-orm";
import { index, integer, sqliteTable as t, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { boards } from "./boards";
import { createdAt, json, updatedAt } from "./columns";

export const boardProperties = t(
  "board_properties",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** text | number | select | multi_select | date | checkbox | url; immutable after creation. */
    type: text("type").notNull(),
    /** Ordered choices for select and multi_select: [{ id, name, color }]. */
    options: json<{ id: string; name: string; color: string | null }[]>("options").notNull().default([]),
    position: integer("position").notNull().default(0),
    showInList: integer("show_in_list", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("board_properties_board_idx").on(tbl.boardId, tbl.position),
    /** Property names are unique per board, ignoring case. */
    uniqueIndex("board_properties_board_name_unique").on(tbl.boardId, sql`lower(${tbl.name})`),
  ],
);
