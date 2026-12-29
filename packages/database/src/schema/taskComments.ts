import { sql } from "drizzle-orm";
import { bigint, boolean, foreignKey, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, json, softDelete, timestamp, updatedAt } from "./columns";
import { tasks } from "./tasks";
import { users } from "./users";
import { workspaceId } from "./workspaceId";

export const taskComments = t(
  "task_comments",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    /** Internal insertion order. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    taskId: text("task_id").notNull(),
    body: text("body").notNull(),
    /** Stored as written so a renamed or deleted account still names the author. */
    authorLabel: text("author_label"),
    authorUserId: text("author_user_id").references(() => users.id),
    /** True when this comment asks the owner a question that needs an answer. */
    needsAnswer: boolean("needs_answer").notNull().default(false),
    /** Up to 4 short answers the owner can pick with one tap, in order; null when none. */
    suggestedAnswers: json<string[]>("suggested_answers"),
    /** When an owner comment, completion, trash or deletion closed an open question. */
    answeredAt: timestamp("answered_at"),
    /** When the owner dismissed the question; undo clears it. */
    dismissedAt: timestamp("dismissed_at"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    foreignKey({
      name: "task_comments_task_fk",
      columns: [tbl.workspaceId, tbl.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    index("task_comments_task_idx").on(tbl.workspaceId, tbl.taskId, tbl.createdAt),
    index("task_comments_open_question_idx")
      .on(tbl.workspaceId, tbl.taskId)
      .where(
        sql`${tbl.needsAnswer} and ${tbl.answeredAt} is null and ${tbl.dismissedAt} is null and ${tbl.deletedAt} is null`,
      ),
    index("task_comments_deleted_at_idx")
      .on(tbl.workspaceId, tbl.deletedAt)
      .where(sql`${tbl.deletedAt} is not null`),
    index("task_comments_delete_batch_idx")
      .on(tbl.workspaceId, tbl.deleteBatchId)
      .where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
