import { index, sqliteTable as t, text } from "drizzle-orm/sqlite-core";
import { isoNow } from "./columns";

/**
 * Board keys a board has moved away from. A key is never given to a different board afterwards (a
 * rename back to its own old key still works), so an old `KEY-12` can never name a stranger's task.
 */
export const retiredBoardKeys = t(
  "retired_board_keys",
  {
    key: text("key").primaryKey(),
    /** No foreign key: the key stays retired even if the board is later purged for good. */
    boardId: text("board_id").notNull(),
    retiredAt: text("retired_at").notNull().default(isoNow),
  },
  (tbl) => [index("retired_board_keys_board_idx").on(tbl.boardId)],
);
