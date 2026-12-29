import { type SQL, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { mayReadBoard } from "./boardAccess";

/** The board the caller's new tasks go to: their own live board, else the first active board. */
export function defaultBoardIdSql(ctx: Ctx): SQL<string | null> {
  const workspaceId = ctx.workspace.id;
  const chosen = ctx.userId
    ? sql`(select m.default_board_id from workspace_members m where m.workspace_id = ${workspaceId} and m.user_id = ${ctx.userId})`
    : sql`null`;
  return sql<string | null>`(
    select boards.id from boards
    where boards.workspace_id = ${workspaceId} and boards.deleted_at is null and boards.archived_at is null
      and ${mayReadBoard(ctx)}
    order by case when boards.id = ${chosen} then 0 else 1 end,
      boards.position asc, boards.created_at asc, boards.id collate "C" asc
    limit 1
  )`;
}

/** The caller's default board, or null when there is no active board. */
export async function readDefaultBoardId(ctx: Ctx): Promise<string | null> {
  const result = await ctx.ws.execute<{ id: string | null }>(
    () => sql`select ${defaultBoardIdSql(ctx)} as id`,
  );
  return result.rows[0]?.id ?? null;
}
