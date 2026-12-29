import { index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";

/** Like `idempotency_keys`, for what belongs to no workspace: accounts, reset links and workspaces. */
export const serverIdempotencyKeys = t(
  "server_idempotency_keys",
  {
    actor: text("actor").notNull(),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    rowId: text("row_id").notNull(),
    requestHash: text("request_hash").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.actor, tbl.key] }),
    index("server_idempotency_keys_created_at_idx").on(tbl.createdAt),
  ],
);
