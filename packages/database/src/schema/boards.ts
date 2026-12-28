import { sql } from "drizzle-orm";
import { index, integer, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, softDelete, timestamp, updatedAt } from "./columns";

export const boards = t(
  "boards",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    /** Short uppercase identifier prefix (WEB); every task on the board reads `${key}-${number}`. */
    key: text("key").notNull(),
    /** The number the next new task on this board takes. Only ever increments: numbers are never reused. */
    nextTaskNumber: integer("next_task_number").notNull().default(1),
    position: integer("position").notNull().default(0),
    /** Hidden from active lists while kept readable; null when the board is active. */
    archivedAt: timestamp("archived_at"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("boards_position_idx").on(tbl.position),
    /** Keys are stored uppercase; the case-insensitive index keeps two spellings apart at the DB level too. */
    uniqueIndex("boards_key_unique").on(sql`lower(${tbl.key})`),
    index("boards_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("boards_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
