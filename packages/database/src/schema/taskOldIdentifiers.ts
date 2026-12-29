import { sql } from "drizzle-orm";
import { foreignKey, index, integer, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { timestamp } from "./columns";
import { tasks } from "./tasks";
import { workspaceId } from "./workspaceId";

/**
 * Identifiers a task has moved away from (board id and number), so old links and `@KEY-N` texts
 * still resolve to the same task after a board move. Numbers are never reused on a board.
 */
export const taskOldIdentifiers = t(
  "task_old_identifiers",
  {
    workspaceId: workspaceId(),
    boardId: text("board_id").notNull(),
    number: integer("number").notNull(),
    taskId: text("task_id").notNull(),
    movedAt: timestamp("moved_at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.boardId, tbl.number] }),
    foreignKey({
      name: "task_old_identifiers_task_fk",
      columns: [tbl.workspaceId, tbl.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    index("task_old_identifiers_task_idx").on(tbl.workspaceId, tbl.taskId),
  ],
);
