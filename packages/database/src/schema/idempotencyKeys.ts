import { index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

/** Keys for idempotent REST creates; a row records the created record for one scope and key. `actor` holds that scope. */
export const idempotencyKeys = t(
  "idempotency_keys",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    actor: text("actor").notNull(),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    rowId: text("row_id").notNull(),
    requestHash: text("request_hash").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.actor, tbl.key] }),
    index("idempotency_keys_created_at_idx").on(tbl.createdAt),
  ],
);
