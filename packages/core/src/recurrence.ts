import { ServiceError } from "@taskboard/platform/errors";
import {
  addDays,
  dayKey,
  dueDay,
  isDateOnly,
  isDateString,
  isTaskDueValue,
  NAIVE_DATETIME,
  splitDue,
  ZONED_DATETIME,
  zonedTimeToUtc,
} from "./time";

/** Every rule parseRecurrence accepts; an empty string or null clears the recurrence. */
export const RECURRENCE_HINT =
  'daily, weekdays, weekly, monthly, yearly, "every N days" or "every N weeks" (N from 1 to 365, case-insensitive); an empty string or null clears the recurrence';

export const REMIND_MAX_MINUTES = 525_600;

/** Validates a reminder offset in minutes: null/undefined clears it, otherwise 0..525600 whole minutes. */
export function validateRemindOffset(offset: number | null | undefined): number | null {
  if (offset === null || offset === undefined) return null;
  if (!Number.isInteger(offset)) {
    throw new ServiceError("invalid", "Reminder: enter a whole number of minutes before the due time");
  }
  if (offset < 0) {
    throw new ServiceError("invalid", "Reminder: minutes before the due time cannot be negative");
  }
  if (offset > REMIND_MAX_MINUTES) {
    throw new ServiceError("invalid", "Reminder: at most 525600 minutes (one year) before the due time");
  }
  return offset;
}

const EVERY_RE = /^every (\d{1,3}) (day|days|week|weeks)$/;

/**
 * Validates a recurrence rule and returns its stored form: lowercase, "every 1 days" folded to daily
 * and "every 1 weeks" to weekly. An empty string means no recurrence.
 */
export function parseRecurrence(input: string | null | undefined): string {
  const rule = (input ?? "").toLowerCase().split(/\s+/).filter(Boolean).join(" ");
  if (
    !rule ||
    rule === "daily" ||
    rule === "weekdays" ||
    rule === "weekly" ||
    rule === "monthly" ||
    rule === "yearly"
  )
    return rule;
  const m = EVERY_RE.exec(rule);
  if (!m)
    throw new ServiceError("invalid", `bad recurrence '${(input ?? "").trim()}': use ${RECURRENCE_HINT}`);
  const n = Number(m[1]);
  if (n < 1 || n > 365)
    throw new ServiceError("invalid", `bad recurrence '${(input ?? "").trim()}': use ${RECURRENCE_HINT}`);
  const unit = m[2]?.startsWith("week") ? "weeks" : "days";
  if (n === 1 && unit === "days") return "daily";
  if (n === 1) return "weekly";
  return `every ${n} ${unit}`;
}

const dayOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
const daysBetween = (from: string, to: string) =>
  Math.round((dayOf(to).getTime() - dayOf(from).getTime()) / 86_400_000);
const dayOfMonth = (day: string) => Number(day.slice(8, 10));

/** Shifts a YYYY-MM-DD calendar day by whole months, clamping the intended day to the month's last day. */
function addMonthsClamped(day: string, months: number, intended: number): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(intended, last)))
    .toISOString()
    .slice(0, 10);
}

/** Only monthly and yearly rules keep an intended day of month; every other rule stores null. */
export function recurrenceDayFor(
  rule: string,
  oldRule: string,
  due: string,
  oldDue: string,
  oldDay: number | null,
  tz: string,
): number | null {
  if ((rule !== "monthly" && rule !== "yearly") || !due) return null;
  const day = dueDay(due, tz);
  if (!day) return null;
  const previous = oldDue ? dueDay(oldDue, tz) : null;
  if (rule === oldRule && oldDay && previous && previous === day) return oldDay;
  return dayOfMonth(day);
}

/**
 * The due date of the occurrence after a task due `due` under `rule`. It steps forward from the due
 * date (not the completion date) until the result is on or after tomorrow in `tz`, so finishing a
 * long-overdue task never leaves a backlog. A time of day on `due` is kept as the same wall clock in
 * `tz`; `intendedClock` overrides it with the recurrence's stored wall clock, so a step onto a
 * spring-forward gap (02:30 does not exist) fires at the first existing instant without changing the
 * clock the following occurrences use. `day` is the intended day of month for monthly/yearly rules,
 * so Jan 31 -> Feb 28 -> Mar 31 does not drift. "" when unusable.
 */
export function nextDue(
  rule: string,
  due: string,
  day: number,
  nowDate: Date,
  tz: string,
  intendedClock: string | null = null,
): string {
  const base = splitDue(due, tz);
  if (!base) return "";
  if (day <= 0) day = dayOfMonth(base.day);
  const nowDay = dayKey(nowDate, tz);
  const tomorrow = addDays(nowDay, 1);
  const clock = base.clock ? (intendedClock ?? base.clock) : null;
  const render = (d: string) => (clock ? zonedTimeToUtc(d, clock, tz).toISOString() : d);

  const byDays = (n: number): string => {
    const diff = daysBetween(base.day, tomorrow);
    let k = Math.ceil(diff / n);
    if (!Number.isFinite(k) || k < 1) k = 1;
    return render(addDays(base.day, k * n));
  };
  const byMonths = (per: number, months: number): string => {
    let k = Math.ceil(months / per);
    if (!Number.isFinite(k) || k < 1) k = 1;
    let cur = addMonthsClamped(base.day, k * per, day);
    if (cur < tomorrow) cur = addMonthsClamped(base.day, (k + 1) * per, day);
    return render(cur);
  };
  const monthsToTomorrow =
    (Number(tomorrow.slice(0, 4)) - Number(base.day.slice(0, 4))) * 12 +
    (Number(tomorrow.slice(5, 7)) - Number(base.day.slice(5, 7)));

  switch (rule) {
    case "daily":
      return byDays(1);
    case "weekly":
      return byDays(7);
    case "weekdays": {
      let cur = base.day;
      if (cur < nowDay) cur = nowDay;
      cur = addDays(cur, 1);
      while (dayOf(cur).getUTCDay() === 6 || dayOf(cur).getUTCDay() === 0) cur = addDays(cur, 1);
      return render(cur);
    }
    case "monthly":
      return byMonths(1, monthsToTomorrow);
    case "yearly":
      return byMonths(12, monthsToTomorrow);
    default: {
      const m = EVERY_RE.exec(rule);
      if (!m) return "";
      const n = Number(m[1]);
      return byDays(m[2]?.startsWith("week") ? n * 7 : n);
    }
  }
}

/** Moves a stored due value by whole calendar days in the workspace zone, keeping its local time of day. */
export function shiftDue(due: string, days: number, tz: string): string {
  const base = splitDue(due, tz);
  if (!base) return "";
  const day = addDays(base.day, days);
  return base.clock ? zonedTimeToUtc(day, base.clock, tz).toISOString() : day;
}

// ---------------------------------------------------------------------------
// due dates, reminders
// ---------------------------------------------------------------------------

/**
 * Stored form of a due value. A date-only value is an all-day due date; anything else is an exact
 * instant and `dueHasTime` follows from that, never from a caller flag. An input without a zone is
 * read in the workspace time zone, not the server's, and impossible days are refused.
 */
export function normalizeTaskDue(
  dueAt: string | null | undefined,
  tz: string,
): { dueAt: string | null; dueHasTime: boolean } {
  if (dueAt === null || dueAt === undefined || dueAt === "") return { dueAt: null, dueHasTime: false };
  const value = dueAt.trim();
  if (!isTaskDueValue(value)) throw new ServiceError("invalid", "Enter a valid due date");
  if (isDateOnly(value)) {
    if (!isDateString(value)) throw new ServiceError("invalid", "Enter a valid due date");
    return { dueAt: value, dueHasTime: false };
  }
  const naive = NAIVE_DATETIME.exec(value);
  let at: Date;
  if (naive) {
    const day = naive[1];
    const hh = naive[2];
    const mm = naive[3];
    const ss = naive[4];
    if (!day || !hh || !mm || !isDateString(day)) throw new ServiceError("invalid", "Enter a valid due date");
    at = zonedTimeToUtc(day, `${hh}:${mm}`, tz);
    if (ss) at = new Date(at.getTime() + Number(ss) * 1000);
  } else if (ZONED_DATETIME.test(value)) {
    at = new Date(value);
  } else {
    throw new ServiceError("invalid", "Enter a due date (YYYY-MM-DD) or a date and time with an offset");
  }
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1) {
    throw new ServiceError("invalid", "Enter a valid due date");
  }
  return { dueAt: at.toISOString(), dueHasTime: true };
}

/**
 * When a reminder fires: the due instant (09:00 local for an all-day task) minus the offset in minutes.
 * `remindOffset = 0` is "at due time".
 */
export function reminderInstant(dueAt: string | null, remindOffset: number | null, tz: string): Date | null {
  if (!dueAt || remindOffset === null) return null;
  const base = isDateOnly(dueAt) ? zonedTimeToUtc(dueAt, "09:00", tz) : new Date(dueAt);
  if (Number.isNaN(base.getTime())) return null;
  return new Date(base.getTime() - remindOffset * 60_000);
}
