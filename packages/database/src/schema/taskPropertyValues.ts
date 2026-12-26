import { index, primaryKey, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { boardProperties } from "./boardProperties";
import { json } from "./columns";
import { tasks } from "./tasks";

export const taskPropertyValues = t(
  "task_property_values",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    propertyId: text("property_id")
      .notNull()
      .references(() => boardProperties.id, { onDelete: "cascade" }),
    /** JSON-encoded value matching the property type; a missing row means no value. */
    value: json<unknown>("value").notNull(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.taskId, tbl.propertyId] }),
    index("task_property_values_property_idx").on(tbl.propertyId),
  ],
);
