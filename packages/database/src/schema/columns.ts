import { sql } from "drizzle-orm";
import { text } from "drizzle-orm/sqlite-core";

/** ISO-8601 UTC with milliseconds, e.g. 2026-10-16T09:30:00.000Z. The one timestamp format in the database. */
export const isoNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

/** Soft-delete columns shared by the trashable tables. Rows of one cascade share `deleteBatchId`. */
export const softDelete = () => ({
  deletedAt: text("deleted_at"),
  deletedBy: text("deleted_by"),
  deleteBatchId: text("delete_batch_id"),
});

export const createdAt = () => text("created_at").notNull().default(isoNow);
export const updatedAt = () => text("updated_at").notNull().default(isoNow);
export const json = <T = unknown>(name: string) => text(name, { mode: "json" }).$type<T>();
