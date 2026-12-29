import { sql } from "drizzle-orm";
import { index, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { timestamp } from "./columns";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

/**
 * Board keys a board has moved away from. A key is never given to a different board afterwards (a
 * rename back to its own old key still works), so an old `KEY-12` can never name a stranger's task.
 */
export const retiredBoardKeys = t(
  "retired_board_keys",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /** No foreign key: the key stays retired even if the board is later purged for good. */
    boardId: text("board_id").notNull(),
    retiredAt: timestamp("retired_at").notNull().default(sql`now()`),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.key] }),
    index("retired_board_keys_board_idx").on(tbl.workspaceId, tbl.boardId),
  ],
);
