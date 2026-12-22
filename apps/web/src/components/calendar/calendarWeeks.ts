import { addDays } from "../../lib/date";

const pad = (n: number) => String(n).padStart(2, "0");

function parseDay(day: string): [number, number, number] {
  const [y = "1970", m = "1", d = "1"] = day.split("-");
  return [Number(y), Number(m), Number(d)];
}

/** The Monday on or before a YYYY-MM-DD day (the app's week start). */
export function startOfWeek(day: string): string {
  const [y, m, d] = parseDay(day);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offset = (weekday + 6) % 7;
  return addDays(day, -offset);
}

/** Adds calendar months to a day, clamping to the last day of the target month. */
export function addMonthsToDay(day: string, deltaMonths: number): string {
  const [y, m, d] = parseDay(day);
  const shifted = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay))}`;
}

export function stepWeekStart(start: string, deltaWeeks: number): string {
  return startOfWeek(addDays(start, deltaWeeks * 7));
}

export function stepMonthStart(start: string, deltaMonths: number): string {
  return startOfWeek(addMonthsToDay(start, deltaMonths));
}

/** Five Monday-first weeks with `start`'s week in the first row. */
export function buildFiveWeekGrid(start: string, weekCount = 5) {
  const weekStart = startOfWeek(start);
  const weeks: string[][] = [];
  let cursor = weekStart;
  for (let w = 0; w < weekCount; w++) {
    const week: string[] = [];
    for (let d = 0; d < 7; d++) {
      week.push(cursor);
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  }
  const to = weeks[weeks.length - 1]?.[6] ?? weekStart;
  return { start: weekStart, from: weekStart, to, weeks };
}

export function calendarRangeLabel(start: string): string {
  const end = addDays(start, 34);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const fmt = (day: string, withYear: boolean) =>
    new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {}),
    }).format(new Date(`${day}T12:00:00Z`));
  if (start.slice(0, 7) === end.slice(0, 7)) {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    }).format(new Date(`${start}T12:00:00Z`));
  }
  return `${fmt(start, !sameYear)} – ${fmt(end, true)}`;
}
