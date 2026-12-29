import { foreignKey, index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { boardProperties } from "./boardProperties";
import { json } from "./columns";
import { tasks } from "./tasks";
import { workspaceId } from "./workspaceId";

export const taskPropertyValues = t(
  "task_property_values",
  {
    workspaceId: workspaceId(),
    taskId: text("task_id").notNull(),
    propertyId: text("property_id").notNull(),
    /** JSON-encoded value matching the property type; a missing row means no value. */
    value: json<unknown>("value").notNull(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.taskId, tbl.propertyId] }),
    foreignKey({
      name: "task_property_values_task_fk",
      columns: [tbl.workspaceId, tbl.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_property_values_property_fk",
      columns: [tbl.workspaceId, tbl.propertyId],
      foreignColumns: [boardProperties.workspaceId, boardProperties.id],
    }).onDelete("cascade"),
    index("task_property_values_property_idx").on(tbl.workspaceId, tbl.propertyId),
  ],
);
