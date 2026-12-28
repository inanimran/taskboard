import { sql } from "drizzle-orm";
import { index, integer, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { timestamp } from "./columns";
import { tasks } from "./tasks";

/**
 * Identifiers a task has moved away from (board id and number), so old links and `@KEY-N` texts
 * still resolve to the same task after a board move. Numbers are never reused on a board.
 */
export const taskOldIdentifiers = t(
  "task_old_identifiers",
  {
    boardId: text("board_id").notNull(),
    number: integer("number").notNull(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    movedAt: timestamp("moved_at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.boardId, tbl.number] }),
    index("task_old_identifiers_task_idx").on(tbl.taskId),
  ],
);
