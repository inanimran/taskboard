import { sql } from "drizzle-orm";
import { bigint, index, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";
import { taskComments } from "./taskComments";
import { tasks } from "./tasks";
import { users } from "./users";

/**
 * A task mentioned as `@WEB-12` in a source task's notes (sourceCommentId null) or a comment.
 * Target and text are fixed when first written; the text stays linked when the target moves board.
 * Rows stay through trash/restore and cascade only when the source or target is purged for good.
 */
export const taskMentions = t(
  "task_mentions",
  {
    id: text("id").primaryKey(),
    /** Internal insertion order. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    sourceTaskId: text("source_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    sourceCommentId: text("source_comment_id").references(() => taskComments.id, { onDelete: "cascade" }),
    targetTaskId: text("target_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** The identifier as written, without the leading `@`. */
    text: text("text").notNull(),
    actor: text("actor"),
    userId: text("user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (tbl) => [
    uniqueIndex("task_mentions_description_target_unique")
      .on(tbl.sourceTaskId, tbl.targetTaskId)
      .where(sql`${tbl.sourceCommentId} is null`),
    uniqueIndex("task_mentions_comment_target_unique")
      .on(tbl.sourceCommentId, tbl.targetTaskId)
      .where(sql`${tbl.sourceCommentId} is not null`),
    index("task_mentions_source_idx").on(tbl.sourceTaskId, tbl.sourceCommentId),
    index("task_mentions_target_idx").on(tbl.targetTaskId),
  ],
);
