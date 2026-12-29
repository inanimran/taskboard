import { sql } from "drizzle-orm";
import { foreignKey, index, integer, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { createdAt, softDelete, updatedAt } from "./columns";
import { workspaceId } from "./workspaceId";

export const boardStages = t(
  "board_stages",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    boardId: text("board_id").notNull(),
    name: text("name").notNull(),
    /** The column's accent colour; null renders in the default colour. */
    color: text("color"),
    position: integer("position").notNull().default(0),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    foreignKey({
      name: "board_stages_board_fk",
      columns: [tbl.workspaceId, tbl.boardId],
      foreignColumns: [boards.workspaceId, boards.id],
    }).onDelete("cascade"),
    index("board_stages_board_idx").on(tbl.workspaceId, tbl.boardId, tbl.position),
    index("board_stages_deleted_at_idx")
      .on(tbl.workspaceId, tbl.deletedAt)
      .where(sql`${tbl.deletedAt} is not null`),
    index("board_stages_delete_batch_idx")
      .on(tbl.workspaceId, tbl.deleteBatchId)
      .where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
