import { index, sqliteTable as t, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns";

/** Keys for idempotent REST creates; a row records the created record for one scope and key. `actor` holds that scope. */
export const idempotencyKeys = t(
  "idempotency_keys",
  {
    actor: text("actor").notNull(),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    rowId: text("row_id").notNull(),
    requestHash: text("request_hash").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [
    uniqueIndex("idempotency_keys_actor_key_unique").on(tbl.actor, tbl.key),
    index("idempotency_keys_created_at_idx").on(tbl.createdAt),
  ],
);
