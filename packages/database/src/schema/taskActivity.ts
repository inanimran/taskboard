import { sql } from "drizzle-orm";
import { index, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { isoNow, json } from "./columns";

/** Append-only task and board log; owner notes saves merge while typing. purgeTrash removes rows of purged tasks/boards. */
export const taskActivity = t(
  "task_activity",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id"),
    boardId: text("board_id"),
    action: text("action").notNull(), // task.created, task.moved, comment.added, …
    actor: text("actor"),
    details: json<Record<string, unknown>>("details"),
    batchId: text("batch_id"),
    at: text("at").notNull().default(isoNow),
  },
  (tbl) => [
    index("task_activity_task_idx").on(tbl.taskId, tbl.at),
    index("task_activity_board_idx").on(tbl.boardId, tbl.at),
    index("task_activity_at_idx").on(tbl.at),
    index("task_activity_batch_idx").on(tbl.batchId),
    /** Feed and per-card agent flags scan only token (agent) events since the seen marker. */
    index("task_activity_agent_idx").on(tbl.at, tbl.taskId).where(sql`substr(${tbl.actor}, 1, 6) = 'token:'`),
    index("task_activity_action_task_idx").on(tbl.action, tbl.taskId),
  ],
);
