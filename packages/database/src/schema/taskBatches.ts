import { sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { createdAt, json } from "./columns";

/** A bulk edit's inverse operations, so the toast's Undo can replay them. */
export const taskBatches = t("task_batches", {
  id: text("id").primaryKey(),
  actor: text("actor"),
  /** `{ taskId, field, from, to }[]`; the inverse is applied in reverse order. */
  ops: json<{ taskId: string; field: string; from: unknown; to: unknown }[]>("ops").notNull(),
  undoneAt: text("undone_at"),
  createdAt: createdAt(),
});
