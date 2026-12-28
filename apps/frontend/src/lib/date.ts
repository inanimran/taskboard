/**
 * UI date formatting and timezone-safe date helpers built on @taskboard/core/browser.
 */
import {
  addDays,
  clockOf,
  dayKey,
  dueDay,
  formatClock,
  formatClockShort,
  isDateOnly,
  isDateString,
  isValidClockTime,
  isValidTimezone,
  nextDue,
  parseTaskIdentifier,
  type TimeFormat,
  zonedParts,
  zonedTimeToUtc,
} from "@taskboard/core/browser";

export {
  addDays,
  clockOf,
  dayKey,
  dueDay,
  formatClock,
  formatClockShort,
  isDateOnly,
  isDateString,
  isValidClockTime,
  nextDue,
  parseTaskIdentifier,
  type TimeFormat,
  zonedParts,
  zonedTimeToUtc,
};

/** The stored setting, with a safe default for old cached responses and mocks. */
export function timeFormatOf(value: TimeFormat | null | undefined): TimeFormat {
  return value === "12h" || value === "24h" ? value : "auto";
}

/** The fixed 12- or 24-hour form for a time field; auto follows the browser's hour cycle. */
export function fixedTimeFormat(timeFormat: TimeFormat, locale?: string): "12h" | "24h" {
  if (timeFormat === "12h" || timeFormat === "24h") return timeFormat;
  const hourCycle = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle;
  return hourCycle === "h11" || hourCycle === "h12" ? "12h" : "24h";
}

/** Formats a wall clock for a time field as parseable "HH:mm" or "h:mm AM/PM". */
export function formatInputClock(time: string, timeFormat: TimeFormat, locale?: string): string {
  return formatClock(time, fixedTimeFormat(timeFormat, locale), locale);
}

export type DueState = "overdue" | "today" | "upcoming" | "none";

export type DueOptions = {
  tz: string;
  timeFormat?: TimeFormat;
  now?: Date;
};

const pad = (n: number) => String(n).padStart(2, "0");

const knownTimezones = new Map<string, boolean>();

/** Checking a zone builds a formatter, too slow to repeat for every date on a page. */
function isKnownTimezone(tz: string): boolean {
  let known = knownTimezones.get(tz);
  if (known === undefined) {
    known = isValidTimezone(tz);
    knownTimezones.set(tz, known);
  }
  return known;
}

export function safeTimezone(tz: string | null | undefined): string {
  const candidate = tz?.trim();
  if (candidate && isKnownTimezone(candidate)) return candidate;
  return "UTC";
}

export function splitDue(
  dueAt: string | null | undefined,
  tz: string,
): { date: string; time: string } | null {
  if (!dueAt) return null;
  const safeTz = safeTimezone(tz);
  const date = dueDay(dueAt, safeTz);
  if (!date) return null;
  const time = isDateOnly(dueAt) ? "" : (clockOf(dueAt, safeTz) ?? "");
  return { date, time };
}

export function composeDueAt(date: string, time: string, tz: string): string | null {
  const d = date.trim();
  if (!d || !isDateString(d)) return null;
  const t = time.trim();
  if (!t) return d;
  if (!isValidClockTime(t)) return null;
  return zonedTimeToUtc(d, t, safeTimezone(tz)).toISOString();
}

/** Next Monday from `now` in `tz` (7 days ahead when today is Monday). */
export function nextWeekDay(tz: string, now: Date = new Date()): string {
  const today = dayKey(now, safeTimezone(tz));
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const delta = (8 - weekday) % 7 || 7;
  return addDays(today, delta);
}

export function quickDueDay(option: "today" | "tomorrow" | "next-week", now: Date, tz: string): string {
  const safeTz = safeTimezone(tz);
  const today = dayKey(now, safeTz);
  if (option === "today") return today;
  if (option === "tomorrow") return addDays(today, 1);
  return nextWeekDay(safeTz, now);
}

const weekdayShortFmt = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  weekday: "short",
});

const monthDayFmt = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
});

const monthDayYearFmt = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const calendarSameYearFmt = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

const calendarWithYearFmt = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatDueTime(dueAt: string, tz: string, timeFormat: TimeFormat = "auto"): string | null {
  const clock = clockOf(dueAt, safeTimezone(tz));
  return clock ? formatClock(clock, timeFormat) : null;
}

/** "9 AM" for a full hour in auto, "09:00" in 24-hour, otherwise the same as `formatDueTime`. */
export function formatDueTimeShort(
  dueAt: string,
  tz: string,
  timeFormat: TimeFormat = "auto",
): string | null {
  const clock = clockOf(dueAt, safeTimezone(tz));
  return clock ? formatClockShort(clock, timeFormat) : null;
}

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();
function getDateTimeFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = dateTimeFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(undefined, { timeZone: tz, dateStyle: "medium" });
    dateTimeFormatters.set(tz, fmt);
  }
  return fmt;
}

/** A date and time for a tooltip, with the time in the chosen setting. */
export function formatDateTime(iso: string, tz: string, timeFormat: TimeFormat = "auto"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const safeTz = safeTimezone(tz);
  const day = getDateTimeFormatter(safeTz).format(date);
  const time = formatDueTime(iso, safeTz, timeFormat);
  return time ? `${day}, ${time}` : day;
}

/** "Dec 22", without the year, for places that already say which year or sit beside "Today". */
export function formatMonthDay(day: string): string {
  const parsed = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? day : monthDayFmt.format(parsed);
}

function formatDayLabel(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  if (day === addDays(today, -1)) return "Yesterday";
  const parsed = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  if (day > today && day <= addDays(today, 6)) {
    return weekdayShortFmt.format(parsed);
  }
  return day.slice(0, 4) === today.slice(0, 4) ? monthDayFmt.format(parsed) : monthDayYearFmt.format(parsed);
}

export function formatDue(
  dueAt: string | null | undefined,
  { tz, timeFormat = "auto", now = new Date() }: DueOptions,
): string | null {
  if (!dueAt) return null;
  const safeTz = safeTimezone(tz);
  const day = dueDay(dueAt, safeTz);
  if (!day) return null;
  const today = dayKey(now, safeTz);
  const dayLabel = formatDayLabel(day, today);
  const timeLabel = formatDueTime(dueAt, safeTz, timeFormat);
  return timeLabel ? `${dayLabel}, ${timeLabel}` : dayLabel;
}

/**
 * Orders two due values by local calendar day in `tz`; within a day all-day tasks come first,
 * then timed tasks by instant. Undated tasks sort last.
 */
export function compareDueAt(a: string | null | undefined, b: string | null | undefined, tz: string): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const safeTz = safeTimezone(tz);
  const dayA = dueDay(a, safeTz) ?? "";
  const dayB = dueDay(b, safeTz) ?? "";
  if (dayA !== dayB) return dayA < dayB ? -1 : 1;
  const timedA = !isDateOnly(a);
  const timedB = !isDateOnly(b);
  if (timedA !== timedB) return timedA ? 1 : -1;
  if (!timedA) return 0;
  const atA = Date.parse(a);
  const atB = Date.parse(b);
  if (Number.isFinite(atA) && Number.isFinite(atB) && atA !== atB) return atA < atB ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function dueState(dueAt: string | null | undefined, { tz, now = new Date() }: DueOptions): DueState {
  if (!dueAt) return "none";
  const safeTz = safeTimezone(tz);
  const day = dueDay(dueAt, safeTz);
  if (!day) return "none";
  const today = dayKey(now, safeTz);
  if (day < today) return "overdue";
  if (day === today) {
    if (!isDateOnly(dueAt)) {
      const at = new Date(dueAt);
      if (!Number.isNaN(at.getTime()) && at.getTime() < now.getTime()) return "overdue";
    }
    return "today";
  }
  return "upcoming";
}

export function formatCalendarDay(day: string, tz: string, now: Date = new Date()): string {
  const today = dayKey(now, safeTimezone(tz));
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  if (day === addDays(today, -1)) return "Yesterday";
  const parsed = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  const fmt = day.slice(0, 4) === today.slice(0, 4) ? calendarSameYearFmt : calendarWithYearFmt;
  return fmt.format(parsed);
}

export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.round((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 45) return "just now";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function buildMondayMonthGrid(yearMonth: string): {
  yearMonth: string;
  year: number;
  month: number;
  label: string;
  weeks: string[][];
  from: string;
  to: string;
} {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(yearMonth);
  const now = new Date();
  const year = match ? Number(match[1]) : now.getFullYear();
  const month = match ? Number(match[2]) : now.getMonth() + 1;
  const firstDay = `${year}-${pad(month)}-01`;
  const lastDayNum = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastDay = `${year}-${pad(month)}-${pad(lastDayNum)}`;

  // getUTCDay(): 0 = Sun, 1 = Mon .. 6 = Sat -> convert to Mon=0 .. Sun=6
  const firstWeekday = (new Date(`${firstDay}T00:00:00Z`).getUTCDay() + 6) % 7;
  const lastWeekday = (new Date(`${lastDay}T00:00:00Z`).getUTCDay() + 6) % 7;
  const gridStart = addDays(firstDay, -firstWeekday);
  const gridEnd = addDays(lastDay, 6 - lastWeekday);

  const weeks: string[][] = [];
  let cursor = gridStart;
  while (cursor <= gridEnd) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(cursor);
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  }

  const label = new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(new Date(`${firstDay}T12:00:00Z`));

  return {
    yearMonth: `${year}-${pad(month)}`,
    year,
    month,
    label,
    weeks,
    from: gridStart,
    to: gridEnd,
  };
}

export function stepYearMonth(yearMonth: string, deltaMonths: number): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(yearMonth);
  const y = match ? Number(match[1]) : new Date().getFullYear();
  const m = match ? Number(match[2]) : new Date().getMonth() + 1;
  const shifted = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}`;
}
