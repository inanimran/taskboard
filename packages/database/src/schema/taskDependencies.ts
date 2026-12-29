import { foreignKey, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";
import { tasks } from "./tasks";
import { workspaceId } from "./workspaceId";

/** `task_id` waits for `depends_on_id`; both tasks are on the same board. */
export const taskDependencies = t(
  "task_dependencies",
  {
    workspaceId: workspaceId(),
    taskId: text("task_id").notNull(),
    dependsOnId: text("depends_on_id").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.taskId, tbl.dependsOnId] }),
    foreignKey({
      name: "task_dependencies_task_fk",
      columns: [tbl.workspaceId, tbl.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_dependencies_depends_on_fk",
      columns: [tbl.workspaceId, tbl.dependsOnId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    index("task_dependencies_depends_on_idx").on(tbl.workspaceId, tbl.dependsOnId),
  ],
);
