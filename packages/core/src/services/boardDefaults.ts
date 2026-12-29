import * as schema from "@taskboard/database/schema";
import { sql } from "drizzle-orm";
import type { Ctx } from "../ctx";

const B = schema.boards;

/** The board id the caller's new tasks go to: their own live board, else the first active board. */
export function defaultBoardIdSql(userId: string | null) {
  if (userId) {
    return sql<
      string | null
    >`(select b2.id from boards b2 where b2.deleted_at is null and b2.archived_at is null order by case when b2.id = (select m.default_board_id from workspace_members m where m.workspace_id = ${schema.ONLY_WORKSPACE_ID} and m.user_id = ${userId}) then 0 else 1 end, b2.position asc, b2.created_at asc, b2.id collate "C" asc limit 1)`;
  }
  return sql<
    string | null
  >`(select b2.id from boards b2 where b2.deleted_at is null and b2.archived_at is null order by b2.position asc, b2.created_at asc, b2.id collate "C" asc limit 1)`;
}

/** Resolves the caller's effective default board id. */
export async function readDefaultBoardId(ctx: Ctx): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: B.id })
    .from(B)
    .where(sql`${B.deletedAt} is null and ${B.archivedAt} is null`)
    .orderBy(
      ctx.userId
        ? sql`case when ${B.id} = (select m.default_board_id from workspace_members m where m.workspace_id = ${schema.ONLY_WORKSPACE_ID} and m.user_id = ${ctx.userId}) then 0 else 1 end`
        : sql`0`,
      sql`${B.position} asc`,
      sql`${B.createdAt} asc`,
      sql`${B.id} collate "C" asc`,
    )
    .limit(1);
  return row?.id ?? null;
}
