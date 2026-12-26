import { index, primaryKey, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns";
import { tasks } from "./tasks";

/** `task_id` waits for `depends_on_id`; both tasks are on the same board. */
export const taskDependencies = t(
  "task_dependencies",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    dependsOnId: text("depends_on_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.taskId, tbl.dependsOnId] }),
    index("task_dependencies_depends_on_idx").on(tbl.dependsOnId),
  ],
);
