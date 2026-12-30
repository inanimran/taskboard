import { customType, text } from "drizzle-orm/pg-core";
import { timestamp } from "./timestamps";
import { users } from "./users";

export { createdAt, timestamp, updatedAt } from "./timestamps";

/** Soft-delete columns shared by the trashable tables. Rows of one cascade share `deleteBatchId`. */
export const softDelete = () => ({
  deletedAt: timestamp("deleted_at"),
  deletedBy: text("deleted_by"),
  deletedByUserId: text("deleted_by_user_id").references(() => users.id),
  deleteBatchId: text("delete_batch_id"),
});

/**
 * JSON that Postgres can also read. Half of a surrogate pair, as from an emoji cut in two, is written as
 * an escape that it stores but later fails on; a text column gets the replacement character for it.
 */
export const jsonText = (value: unknown): string =>
  JSON.stringify(value)?.replace(/\\\\|\\ud[89a-f][0-9a-f]{2}/g, (part) =>
    part === "\\\\" ? part : "\\ufffd",
  );

const rawJsonb = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return "jsonb";
  },
  toDriver(value) {
    return jsonText(value);
  },
  fromDriver(value) {
    return value;
  },
});

/** JSON parsed once by the driver; toDriver/fromDriver pass JS values through. */
export const json = <T = unknown>(name: string) => rawJsonb(name).$type<T>();

const rawJson = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return "json";
  },
  toDriver(value) {
    return jsonText(value);
  },
  fromDriver(value) {
    return value;
  },
});

/** `json` keeps key order, unlike `jsonb`. */
export const jsonOrdered = <T = unknown>(name: string) => rawJson(name).$type<T>();
