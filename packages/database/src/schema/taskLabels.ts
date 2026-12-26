import { index, primaryKey, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { labels } from "./labels";
import { tasks } from "./tasks";

export const taskLabels = t(
  "task_labels",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    labelId: text("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.taskId, tbl.labelId] }),
    index("task_labels_label_idx").on(tbl.labelId),
  ],
);
