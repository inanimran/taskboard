import { normalizeTimezone } from "@taskboard/platform/timezone";

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day, as an ISO date string (YYYY-MM-DD). */
export function isDateString(s: unknown): s is string {
  if (typeof s !== "string" || !DATE_RE.test(s) || s.startsWith("0000-")) return false;
  const date = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(s);
}

/** A due value without a time is an all-day task; anything else is an exact instant. */
export const isDateOnly = (due: string): boolean => DATE_RE.test(due);

/** A real 24-hour clock time: "00:00" through "23:59". */
export function isValidClockTime(time: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return false;
  return Number(match[1]) <= 23 && Number(match[2]) <= 59;
}

/** How the owner wants times shown: as the browser's language does, or fixed 12- or 24-hour. */
export const TIME_FORMATS = ["auto", "12h", "24h"] as const;
export type TimeFormat = (typeof TIME_FORMATS)[number];

const pad2 = (n: number) => String(n).padStart(2, "0");

const autoClockFormatters = new Map<string, Intl.DateTimeFormat>();
function autoClockFormatter(
  locale: string | undefined,
  opts: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${opts.hour ?? ""}|${opts.minute ?? ""}`;
  let fmt = autoClockFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...opts });
    autoClockFormatters.set(key, fmt);
  }
  return fmt;
}

/** Formats an "HH:mm" wall clock in the chosen setting; auto follows the browser's language. */
export function formatClock(time: string, format: TimeFormat = "auto", locale?: string): string {
  if (!isValidClockTime(time)) return time;
  const hh = Number(time.slice(0, 2));
  const mm = time.slice(3, 5);
  if (format === "24h") return `${pad2(hh)}:${mm}`;
  if (format === "12h") {
    const hour = hh % 12 || 12;
    return `${hour}:${mm} ${hh < 12 ? "AM" : "PM"}`;
  }
  const instant = new Date(Date.UTC(2000, 0, 1, hh, Number(mm)));
  return autoClockFormatter(locale, { hour: "numeric", minute: "2-digit" }).format(instant);
}

/** The compact form used in calendars: "9 AM" in auto at a full hour, "HH:mm" in 24-hour. */
export function formatClockShort(time: string, format: TimeFormat = "auto", locale?: string): string {
  if (!isValidClockTime(time)) return time;
  if (format === "24h" || format === "12h") return formatClock(time, format, locale);
  if (time.slice(3, 5) !== "00") return formatClock(time, format, locale);
  const hh = Number(time.slice(0, 2));
  return autoClockFormatter(locale, { hour: "numeric" }).format(new Date(Date.UTC(2000, 0, 1, hh, 0)));
}

/** A calendar day that exists; a leap day counts, 31 February does not. */
const isRealDay = (day: string): boolean => isDateString(day);

/** A naive date-time read in the workspace zone; the time may carry seconds and a fraction. */
export const NAIVE_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
/** A date-time that names its own zone (`Z` or ±hh:mm), with the day and clock captured separately. */
export const ZONED_DATETIME =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * True for a due value that names a real instant: an existing calendar day (leap days included) and,
 * when there is one, a real 24-hour clock time. Impossible values such as `2027-02-31` or `25:00`
 * are refused before they can be stored as a day key that no two readers agree on.
 */
export function isTaskDueValue(value: string): boolean {
  if (isRealDay(value)) return true;
  const naive = NAIVE_DATETIME.exec(value);
  if (naive) {
    const day = naive[1];
    const hh = naive[2];
    const mm = naive[3];
    const ss = naive[4];
    if (!day || !hh || !mm) return false;
    return isRealDay(day) && isValidClockTime(`${hh}:${mm}`) && (ss === undefined || Number(ss) <= 59);
  }
  const zoned = ZONED_DATETIME.exec(value);
  if (!zoned || Number.isNaN(Date.parse(value))) return false;
  const day = zoned[1];
  const hh = zoned[2];
  const mm = zoned[3];
  const ss = zoned[4];
  if (!day || !hh || !mm) return false;
  return isRealDay(day) && isValidClockTime(`${hh}:${mm}`) && (ss === undefined || Number(ss) <= 59);
}

type Parts = { y: number; m: number; d: number; hh: number; mm: number; ss: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** The wall-clock parts of an instant in `tz`. */
export function zonedParts(instant: Date, tz: string): Parts {
  let y = 0;
  let m = 0;
  let d = 0;
  let hh = 0;
  let mm = 0;
  let ss = 0;
  for (const p of formatter(tz).formatToParts(instant)) {
    if (p.type === "year") y = Number(p.value);
    else if (p.type === "month") m = Number(p.value);
    else if (p.type === "day") d = Number(p.value);
    else if (p.type === "hour") hh = Number(p.value);
    else if (p.type === "minute") mm = Number(p.value);
    else if (p.type === "second") ss = Number(p.value);
  }
  return { y, m, d, hh, mm, ss };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Calendar day (YYYY-MM-DD) the instant falls on in `tz`. */
export function dayKey(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** Day key shifted by whole calendar days; pure date arithmetic, immune to DST. */
export function addDays(day: string, n: number): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetweenDays(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00.000Z`).getTime();
  const b = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

type DueParts = { day: string; clock: string | null };

/** Splits a stored due value into its local calendar day and wall clock. */
export function splitDue(due: string, tz: string): DueParts | null {
  if (due.length < 10 || !DATE_RE.test(due.slice(0, 10))) return null;
  if (due.length === 10) return { day: due.slice(0, 10), clock: null };
  if (!Number.isNaN(Date.parse(due)) && /T\d{2}:\d{2}/.test(due)) {
    const at = new Date(due);
    const p = zonedParts(at, tz);
    return {
      day: dayKey(at, tz),
      clock: `${pad(p.hh)}:${pad(p.mm)}`,
    };
  }
  return null;
}

/**
 * The UTC instant at which the wall clock in `tz` reads `day` `time` (HH:mm). A time that does not
 * exist (spring-forward gap) moves forward by the gap; a repeated hour picks the earlier instant.
 */
export function zonedTimeToUtc(day: string, time: string, tz: string): Date {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  const hh = Number(time.slice(0, 2));
  const mm = Number(time.slice(3, 5));
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (instant: number): number => {
    const p = zonedParts(new Date(instant), tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - instant;
  };
  const matches = (instant: number): boolean => instant + offsetAt(instant) === wall;
  const before = offsetAt(wall - 86_400_000);
  const after = offsetAt(wall + 86_400_000);
  for (const offset of [before, after]) {
    const instant = wall - offset;
    if (matches(instant)) return new Date(instant);
  }
  return new Date(wall - before);
}

/** Whether `tz` is a time zone name the runtime accepts; offsets like +05:30 are refused. */
export function isValidTimezone(tz: string): boolean {
  return normalizeTimezone(tz) !== null;
}

/** The IANA name `Intl` resolves `tz` to, e.g. `europe/london` -> `Europe/London`; unknown names pass through. */
export function canonicalTimezone(tz: string): string {
  return normalizeTimezone(tz) ?? tz.trim();
}

/** The calendar day a task is due on in `tz`, or null when it has no due date. */
export function dueDay(dueAt: string | null, tz: string): string | null {
  if (!dueAt) return null;
  if (isDateOnly(dueAt)) return dueAt;
  const t = new Date(dueAt);
  return Number.isNaN(t.getTime()) ? null : dayKey(t, tz);
}

/** The local wall clock (HH:mm) of a timed due value, or null for all-day/unset values. */
export function clockOf(due: string | null | undefined, tz: string): string | null {
  if (!due || isDateOnly(due)) return null;
  const at = new Date(due);
  if (Number.isNaN(at.getTime())) return null;
  const p = zonedParts(at, tz);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

/**
 * The instant on caller day `day` whose shared-zone wall clock is `clock`, near an existing due
 * instant `referenceDue`. Returns null only for an unusable reference.
 */
export function instantForClockOnCallerDay(
  day: string,
  clock: string,
  callerTz: string,
  sharedTz: string,
  referenceDue: string,
): string | null {
  const ref = new Date(referenceDue);
  if (Number.isNaN(ref.getTime()) || !isValidClockTime(clock) || !isDateString(day)) return null;
  const oldCallerDay = dayKey(ref, callerTz);
  const oldSharedDay = dayKey(ref, sharedTz);
  if (!isDateString(oldCallerDay) || !isDateString(oldSharedDay)) return null;
  const baseShared = addDays(oldSharedDay, daysBetweenDays(oldCallerDay, day));
  let fallback: string | null = null;
  for (const offset of [0, -1, 1, -2, 2]) {
    const sharedDay = addDays(baseShared, offset);
    const at = zonedTimeToUtc(sharedDay, clock, sharedTz);
    if (dayKey(at, callerTz) !== day) continue;
    if (clockOf(at.toISOString(), sharedTz) === clock) return at.toISOString();
    if (fallback === null) fallback = at.toISOString();
  }
  return fallback;
}
