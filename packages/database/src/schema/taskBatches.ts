import { primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, json, timestamp } from "./columns";
import { users } from "./users";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

/** A bulk edit's inverse operations, so the toast's Undo can replay them. */
export const taskBatches = t(
  "task_batches",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    actor: text("actor"),
    userId: text("user_id").references(() => users.id),
    /** `{ taskId, field, from, to }[]`; the inverse is applied in reverse order. */
    ops: json<{ taskId: string; field: string; from: unknown; to: unknown }[]>("ops").notNull(),
    undoneAt: timestamp("undone_at"),
    createdAt: createdAt(),
  },
  (tbl) => [primaryKey({ columns: [tbl.workspaceId, tbl.id] })],
);
