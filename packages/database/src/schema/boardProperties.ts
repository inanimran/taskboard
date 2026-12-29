import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  primaryKey,
  pgTable as t,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { createdAt, json, updatedAt } from "./columns";
import { workspaceId } from "./workspaceId";

export const boardProperties = t(
  "board_properties",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    boardId: text("board_id").notNull(),
    name: text("name").notNull(),
    /** text | number | select | multi_select | date | checkbox | url; immutable after creation. */
    type: text("type").notNull(),
    /** Ordered choices for select and multi_select: [{ id, name, color }]. */
    options: json<{ id: string; name: string; color: string | null }[]>("options")
      .notNull()
      .default(sql`'[]'::jsonb`),
    position: integer("position").notNull().default(0),
    showInList: boolean("show_in_list").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    foreignKey({
      name: "board_properties_board_fk",
      columns: [tbl.workspaceId, tbl.boardId],
      foreignColumns: [boards.workspaceId, boards.id],
    }).onDelete("cascade"),
    index("board_properties_board_idx").on(tbl.workspaceId, tbl.boardId, tbl.position),
    /** Property names are unique per board, ignoring case. */
    uniqueIndex("board_properties_board_name_unique").on(
      tbl.workspaceId,
      tbl.boardId,
      sql`lower(${tbl.name})`,
    ),
  ],
);
