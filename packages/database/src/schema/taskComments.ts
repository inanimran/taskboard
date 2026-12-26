import { sql } from "drizzle-orm";
import { index, integer, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { createdAt, json, softDelete, updatedAt } from "./columns";
import { tasks } from "./tasks";

export const taskComments = t(
  "task_comments",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    /** Stored as written so a renamed or deleted account still names the author. */
    authorLabel: text("author_label"),
    /** True when this comment asks the owner a question that needs an answer. */
    needsAnswer: integer("needs_answer", { mode: "boolean" }).notNull().default(false),
    /** Up to 4 short answers the owner can pick with one tap, in order; null when none. */
    suggestedAnswers: json<string[]>("suggested_answers"),
    /** When an owner comment, completion, trash or deletion closed an open question. */
    answeredAt: text("answered_at"),
    /** When the owner dismissed the question; undo clears it. */
    dismissedAt: text("dismissed_at"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("task_comments_task_idx").on(tbl.taskId, tbl.createdAt),
    index("task_comments_open_question_idx")
      .on(tbl.taskId)
      .where(
        sql`${tbl.needsAnswer} = 1 and ${tbl.answeredAt} is null and ${tbl.dismissedAt} is null and ${tbl.deletedAt} is null`,
      ),
    index("task_comments_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("task_comments_delete_batch_idx")
      .on(tbl.deleteBatchId)
      .where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
