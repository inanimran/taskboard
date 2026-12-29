import { sql } from "drizzle-orm";
import { bigint, foreignKey, index, primaryKey, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";
import { taskComments } from "./taskComments";
import { tasks } from "./tasks";
import { users } from "./users";
import { workspaceId } from "./workspaceId";

/**
 * A task mentioned as `@WEB-12` in a source task's notes (sourceCommentId null) or a comment.
 * Target and text are fixed when first written; the text stays linked when the target moves board.
 * Rows stay through trash/restore and cascade only when the source or target is purged for good.
 */
export const taskMentions = t(
  "task_mentions",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    /** Internal insertion order. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    sourceTaskId: text("source_task_id").notNull(),
    sourceCommentId: text("source_comment_id"),
    targetTaskId: text("target_task_id").notNull(),
    /** The identifier as written, without the leading `@`. */
    text: text("text").notNull(),
    actor: text("actor"),
    userId: text("user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    foreignKey({
      name: "task_mentions_source_task_fk",
      columns: [tbl.workspaceId, tbl.sourceTaskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_mentions_source_comment_fk",
      columns: [tbl.workspaceId, tbl.sourceCommentId],
      foreignColumns: [taskComments.workspaceId, taskComments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_mentions_target_task_fk",
      columns: [tbl.workspaceId, tbl.targetTaskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    uniqueIndex("task_mentions_description_target_unique")
      .on(tbl.workspaceId, tbl.sourceTaskId, tbl.targetTaskId)
      .where(sql`${tbl.sourceCommentId} is null`),
    uniqueIndex("task_mentions_comment_target_unique")
      .on(tbl.workspaceId, tbl.sourceCommentId, tbl.targetTaskId)
      .where(sql`${tbl.sourceCommentId} is not null`),
    index("task_mentions_source_idx").on(tbl.workspaceId, tbl.sourceTaskId, tbl.sourceCommentId),
    index("task_mentions_target_idx").on(tbl.workspaceId, tbl.targetTaskId),
  ],
);
