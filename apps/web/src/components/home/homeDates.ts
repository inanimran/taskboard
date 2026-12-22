import type { HomeTaskGroups } from "@taskboard/client";
import {
  composeDueAt,
  dayKey,
  dueDay,
  formatDue,
  formatDueTime,
  isDateOnly,
  quickDueDay,
  splitDue,
  type TimeFormat,
  timeFormatOf,
} from "../../lib/date";

export type HomeTask = HomeTaskGroups["today"][number];
export type HomeSectionKey = keyof HomeTaskGroups["counts"];
export type QuickDay = "today" | "tomorrow" | "next-week";

const PRIORITY_ORDER: Record<string, number> = { high: 0, normal: 1, low: 2, none: 3 };
const DAY_MS = 86_400_000;

const timeOf = (task: HomeTask) => (task.dueAt && !isDateOnly(task.dueAt) ? task.dueAt : "");

/** Timed tasks first, by time, then the rest by priority. */
function byTimeThenPriority(a: HomeTask, b: HomeTask): number {
  const [timeA, timeB] = [timeOf(a), timeOf(b)];
  if (timeA || timeB) {
    if (!timeA || !timeB) return timeA ? -1 : 1;
    if (timeA !== timeB) return timeA < timeB ? -1 : 1;
  }
  return (
    (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3) ||
    (a.title ?? "").localeCompare(b.title ?? "")
  );
}

/** The order of a section; the server's own order where it already is the right one. */
export function sortSection(section: HomeSectionKey, tasks: HomeTask[], tz: string): HomeTask[] {
  if (section === "noDate" || section === "doneToday") return tasks;
  const day = (task: HomeTask) => dueDay(task.dueAt, tz) ?? "";
  return [...tasks].sort((a, b) => day(a).localeCompare(day(b)) || byTimeThenPriority(a, b));
}

/** "2 days", counted in calendar days of the time zone. */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

const weekday = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "short" });

/**
 * What a row adds to its heading: how old an overdue task is, the time of a task today, and the day of
 * an upcoming one unless the row above (`previous`) already says it.
 */
export function dateCell(
  section: HomeSectionKey,
  task: HomeTask,
  previous: HomeTask | undefined,
  { tz, timeFormat: rawFormat, now }: { tz: string; timeFormat?: TimeFormat; now: Date },
): string {
  const timeFormat = timeFormatOf(rawFormat);
  if (section === "doneToday")
    return (task.completedAt && formatDueTime(task.completedAt, tz, timeFormat)) || "";
  if (!task.dueAt) return "";
  const time = formatDueTime(task.dueAt, tz, timeFormat) ?? "";
  if (section === "today" || section === "noDate") return time;
  const day = dueDay(task.dueAt, tz) ?? "";
  const today = dayKey(now, tz);
  if (section === "overdue") return day < today ? count(daysBetween(day, today), "day") : time;
  if (previous && dueDay(previous.dueAt, tz) === day) return time;
  if (!time) return formatDue(day, { tz, timeFormat, now }) ?? "";
  return `${weekday.format(new Date(`${day}T12:00:00Z`))} ${time}`;
}

/** A new due date on `day`. The time stays, unless that would make the task overdue again at once. */
export function dueOnDay(dueAt: string | null, day: string, now: Date, tz: string): string {
  const time = splitDue(dueAt, tz)?.time;
  const timed = time ? composeDueAt(day, time, tz) : null;
  return timed && Date.parse(timed) > now.getTime() ? timed : day;
}

/** The quick moves that would change something for this task. */
export function quickDaysFor(dueAt: string | null, now: Date, tz: string): QuickDay[] {
  const current =
    dueAt && dueOnDay(dueAt, dueDay(dueAt, tz) ?? "", now, tz) === dueAt ? dueDay(dueAt, tz) : null;
  return (["today", "tomorrow", "next-week"] as const).filter((day) => quickDueDay(day, now, tz) !== current);
}

/** "today", "tomorrow", "Mon", "Jan 4", to go after "Moved to". */
export function dayInSentence(day: string, now: Date, tz: string, timeFormat: TimeFormat = "auto"): string {
  const text = formatDue(day, { tz, timeFormat, now }) ?? day;
  return ["Today", "Tomorrow", "Yesterday"].includes(text) ? text.toLowerCase() : text;
}

/** An instant for the middle of a sentence: "6:40 PM", "yesterday, 6:40 PM", "Dec 19, 6:40 PM". */
export function momentText(iso: string, now: Date, tz: string, timeFormat: TimeFormat = "auto"): string {
  const time = formatDueTime(iso, tz, timeFormat) ?? "";
  const day = dayKey(new Date(iso), tz);
  return day === dayKey(now, tz) ? time : `${dayInSentence(day, now, tz, timeFormat)}, ${time}`;
}

/** How long ago a reminder was meant for: "35 min late", "2 hours late", "3 days late". */
export function lateText(iso: string, now: Date): string | null {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return null;
  if (minutes < 60) return `${minutes} min late`;
  if (minutes < 24 * 60) return `${count(Math.floor(minutes / 60), "hour")} late`;
  return `${count(Math.floor(minutes / (24 * 60)), "day")} late`;
}
