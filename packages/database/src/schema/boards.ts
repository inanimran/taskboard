import { sql } from "drizzle-orm";
import { index, integer, sqliteTable as t, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, softDelete, updatedAt } from "./columns";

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
    /** Marks the board as starred; it does not change its place in the list. */
    starred: integer("starred", { mode: "boolean" }).notNull().default(false),
    /** Target of home quick-add and task creation without a board. Exactly one board is the default. */
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull().default(0),
    /** Hidden from active lists while kept readable; null when the board is active. */
    archivedAt: text("archived_at"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("boards_position_idx").on(tbl.position),
    /** Keys are stored uppercase; the case-insensitive index keeps two spellings apart at the DB level too. */
    uniqueIndex("boards_key_unique").on(sql`lower(${tbl.key})`),
    /** At most one live default board. */
    uniqueIndex("boards_live_default_unique")
      .on(tbl.isDefault)
      .where(sql`${tbl.isDefault} = 1 and ${tbl.deletedAt} is null`),
    index("boards_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("boards_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
