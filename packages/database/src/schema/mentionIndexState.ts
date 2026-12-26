import { integer, sqliteTable as t, text } from "drizzle-orm/sqlite-core";

/** Progress of the one-time background index of existing notes and comments after upgrade. */
export const mentionIndexState = t("mention_index_state", {
  id: integer("id").primaryKey(),
  maxTaskRowid: integer("max_task_rowid"),
  maxCommentRowid: integer("max_comment_rowid"),
  taskCursor: text("task_cursor").notNull().default(""),
  commentCursor: text("comment_cursor").notNull().default(""),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
});
