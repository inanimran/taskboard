import { sql } from "drizzle-orm";
import { customType, text } from "drizzle-orm/pg-core";

const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const PG_TIMESTAMP =
  /^(\d{4,})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([+-]\d{2}(?::?\d{2})?(?::?\d{2})?|Z)?$/;

function validParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return false;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  probe.setUTCHours(hour, minute, second, 0);
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second
  );
}

function parseDriverTimestamp(value: string): string {
  const match = PG_TIMESTAMP.exec(value.trim());
  if (!match) throw new Error(`Invalid timestamp from database: ${JSON.stringify(value)}`);
  const [, year, month, day, hour, minute, second, fraction = "", zone = "Z"] = match;
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`Invalid timestamp from database: ${JSON.stringify(value)}`);
  }
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  const h = Number(hour);
  const mi = Number(minute);
  const s = Number(second);
  if (!validParts(y, mo, d, h, mi, s)) {
    throw new Error(`Invalid timestamp from database: ${JSON.stringify(value)}`);
  }
  let offsetMs = 0;
  if (zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replaceAll(":", "");
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMinutes = Number(digits.slice(2, 4) || "0");
    const offsetSeconds = Number(digits.slice(4, 6) || "0");
    if (offsetHours > 23 || offsetMinutes > 59 || offsetSeconds > 59) {
      throw new Error(`Invalid timestamp from database: ${JSON.stringify(value)}`);
    }
    offsetMs = sign * (offsetHours * 3600 + offsetMinutes * 60 + offsetSeconds) * 1000;
  }
  const millis = fraction ? Number(`${fraction}000`.slice(0, 3)) : 0;
  const probe = new Date(0);
  probe.setUTCFullYear(y, mo - 1, d);
  probe.setUTCHours(h, mi, s, 0);
  const date = new Date(probe.getTime() - offsetMs + millis);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid timestamp from database: ${JSON.stringify(value)}`);
  }
  return date.toISOString();
}

const pgTimestamp = customType<{ data: string; driverData: Date | string }>({
  dataType() {
    return "timestamptz(3)";
  },
  toDriver(value) {
    if (typeof value !== "string") throw new Error("Invalid timestamp: expected an ISO date string");
    const match = ISO_TIMESTAMP.exec(value);
    if (!match) throw new Error(`Invalid timestamp: ${JSON.stringify(value)}`);
    const [, year, month, day, hour, minute, second, , zone] = match;
    if (
      year === undefined ||
      month === undefined ||
      day === undefined ||
      hour === undefined ||
      minute === undefined ||
      second === undefined ||
      zone === undefined ||
      !validParts(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second))
    ) {
      throw new Error(`Invalid timestamp: ${JSON.stringify(value)}`);
    }
    if (zone !== "Z") {
      const offsetHours = Number(zone.slice(1, 3));
      const offsetMinutes = Number(zone.slice(4, 6));
      if (offsetHours > 23 || offsetMinutes > 59) {
        throw new Error(`Invalid timestamp: ${JSON.stringify(value)}`);
      }
    }
    return value;
  },
  fromDriver(value) {
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) throw new Error("Invalid timestamp from database");
      return value.toISOString();
    }
    return parseDriverTimestamp(value);
  },
});

/** App-side ISO-8601 UTC with milliseconds, e.g. 2026-10-16T09:30:00.000Z, for timestamptz columns. */
export const timestamp = (name: string) => pgTimestamp(name);

/** Soft-delete columns shared by the trashable tables. Rows of one cascade share `deleteBatchId`. */
export const softDelete = () => ({
  deletedAt: timestamp("deleted_at"),
  deletedBy: text("deleted_by"),
  deleteBatchId: text("delete_batch_id"),
});

export const createdAt = () => timestamp("created_at").notNull().default(sql`now()`);
export const updatedAt = () => timestamp("updated_at").notNull().default(sql`now()`);
const rawJsonb = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return "jsonb";
  },
  toDriver(value) {
    return JSON.stringify(value);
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
    return JSON.stringify(value);
  },
  fromDriver(value) {
    return value;
  },
});

/** `json` keeps key order, unlike `jsonb`. */
export const jsonOrdered = <T = unknown>(name: string) => rawJson(name).$type<T>();
