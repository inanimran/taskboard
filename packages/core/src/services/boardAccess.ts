import { type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Ctx } from "../ctx";

/**
 * Which boards of the workspace the caller may see: today all of them. Everything that finds or lists
 * boards asks here, and everything that lists what is on boards asks `onActiveBoard`, so a rule for
 * private boards has one place to go. Used where the table is named `boards`, without another name.
 */
export function mayReadBoard(_ctx: Ctx): SQL {
  return sql`true`;
}

/** For a row on a board, such as a task: the caller may see that board, and it is not archived. */
export function onActiveBoard(ctx: Ctx, boardId: PgColumn): SQL {
  return sql`not exists (
    select 1 from boards
    where boards.workspace_id = ${ctx.workspace.id} and boards.id = ${boardId}
      and (boards.archived_at is not null or not ${mayReadBoard(ctx)})
  )`;
}
