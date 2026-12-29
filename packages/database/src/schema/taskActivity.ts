import { sql } from "drizzle-orm";
import { bigint, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { jsonOrdered, timestamp } from "./columns";
import { users } from "./users";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

/** Append-only task and board log; owner notes saves merge while typing. purgeTrash removes rows of purged tasks/boards. */
export const taskActivity = t(
  "task_activity",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    /** Internal insertion order. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    taskId: text("task_id"),
    boardId: text("board_id"),
    action: text("action").notNull(), // task.created, task.moved, comment.added, …
    actor: text("actor"),
    userId: text("user_id").references(() => users.id),
    details: jsonOrdered<Record<string, unknown>>("details"),
    batchId: text("batch_id"),
    at: timestamp("at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    index("task_activity_task_idx").on(tbl.workspaceId, tbl.taskId, tbl.at, tbl.seq),
    index("task_activity_board_idx").on(tbl.workspaceId, tbl.boardId, tbl.at, tbl.seq),
    index("task_activity_at_idx").on(tbl.workspaceId, tbl.at, tbl.seq),
    index("task_activity_batch_idx").on(tbl.workspaceId, tbl.batchId).where(sql`${tbl.batchId} is not null`),
    /** Feed and per-card agent flags scan only token (agent) events since the seen marker. */
    index("task_activity_agent_idx")
      .on(tbl.workspaceId, tbl.at, tbl.seq, tbl.taskId)
      .where(sql`left(${tbl.actor}, 6) = 'token:'`),
    index("task_activity_action_task_idx").on(tbl.workspaceId, tbl.action, tbl.taskId),
  ],
);
