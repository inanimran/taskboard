import { sql } from "drizzle-orm";
import { foreignKey, index, integer, primaryKey, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { createdAt, updatedAt } from "./columns";
import { workspaceId } from "./workspaceId";

export const labels = t(
  "labels",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    boardId: text("board_id").notNull(),
    name: text("name").notNull(),
    color: text("color"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    foreignKey({
      name: "labels_board_fk",
      columns: [tbl.workspaceId, tbl.boardId],
      foreignColumns: [boards.workspaceId, boards.id],
    }).onDelete("cascade"),
    index("labels_board_idx").on(tbl.workspaceId, tbl.boardId, tbl.position),
    /** Label names are unique per board, ignoring case. */
    uniqueIndex("labels_board_name_unique").on(tbl.workspaceId, tbl.boardId, sql`lower(${tbl.name})`),
  ],
);
