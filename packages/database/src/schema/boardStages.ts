import { sql } from "drizzle-orm";
import { index, integer, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { boards } from "./boards";
import { createdAt, softDelete, updatedAt } from "./columns";

export const boardStages = t(
  "board_stages",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The column's accent colour; null renders in the default colour. */
    color: text("color"),
    position: integer("position").notNull().default(0),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("board_stages_board_idx").on(tbl.boardId, tbl.position),
    index("board_stages_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("board_stages_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
