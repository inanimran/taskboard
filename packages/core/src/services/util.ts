import type { Db } from "@taskboard/database";
import type { PgTable } from "drizzle-orm/pg-core";

export const CHUNK_SIZE = 500;

export function chunks<T>(items: T[], size = CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export const isDict = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Multi-row insert in chunks that stay below Postgres's 65535 bind parameters per statement. */
export async function insertMany<T extends PgTable>(
  db: Db,
  table: T,
  rows: T["$inferInsert"][],
): Promise<void> {
  if (!rows.length) return;
  const width = Object.keys(rows[0] as object).length;
  const perStatement = Math.max(1, Math.floor(60_000 / Math.max(1, width)));
  for (const chunk of chunks(rows, perStatement)) {
    await db.insert(table).values(chunk as never);
  }
}
