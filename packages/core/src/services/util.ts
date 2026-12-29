import { getTableColumns } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Ctx } from "../ctx";
import type { NewRow } from "../workspaceDb";

export const CHUNK_SIZE = 500;

export function chunks<T>(items: T[], size = CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export const isDict = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A table's columns as the API shows them: without the workspace, which every reader already knows. */
export function shownColumns<T extends PgTable>(table: T): Omit<T["_"]["columns"], "workspaceId"> {
  const { workspaceId: _workspaceId, ...columns } = getTableColumns(table);
  return columns as Omit<T["_"]["columns"], "workspaceId">;
}

/** Multi-row insert in chunks that stay below Postgres's 65535 bind parameters per statement. */
export async function insertMany<T extends PgTable & { workspaceId: PgColumn }>(
  ctx: Ctx,
  table: T,
  rows: NewRow<T>[],
): Promise<void> {
  if (!rows.length) return;
  // One more for the workspace, which the guard adds to every row.
  const width = Object.keys(rows[0] as object).length + 1;
  const perStatement = Math.max(1, Math.floor(60_000 / width));
  for (const chunk of chunks(rows, perStatement)) {
    await ctx.ws.insert(table).values(chunk as never);
  }
}
