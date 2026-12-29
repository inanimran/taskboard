import { foreignKey, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { labels } from "./labels";
import { tasks } from "./tasks";
import { workspaceId } from "./workspaceId";

export const taskLabels = t(
  "task_labels",
  {
    workspaceId: workspaceId(),
    taskId: text("task_id").notNull(),
    labelId: text("label_id").notNull(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.taskId, tbl.labelId] }),
    foreignKey({
      name: "task_labels_task_fk",
      columns: [tbl.workspaceId, tbl.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_labels_label_fk",
      columns: [tbl.workspaceId, tbl.labelId],
      foreignColumns: [labels.workspaceId, labels.id],
    }).onDelete("cascade"),
    index("task_labels_label_idx").on(tbl.workspaceId, tbl.labelId),
  ],
);
