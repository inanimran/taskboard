import type { Db } from "@taskboard/database";
import { sql } from "drizzle-orm";

/** Same wait as core's writes: a lock that is not granted in time fails the write at once. */
export const PLATFORM_LOCK_WAIT_MS = 8_000;

/** Runs a platform write transaction with the same lock timeout as core's `tx`. */
export async function platformTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local lock_timeout = ${PLATFORM_LOCK_WAIT_MS}`));
    return await fn(tx as unknown as Db);
  });
}
