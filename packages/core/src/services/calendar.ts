import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { addDays, dueDay, isDateOnly, isDateString, zonedParts, zonedTimeToUtc } from "../time";
import { loadReadContext, type Task, type TaskCard, toTaskCard } from "./shared";
import { getTask, updateTask } from "./tasks";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);
const MAX_RANGE_DAYS = 400;

export type CalendarTask = TaskCard & {
  /** Calendar day (YYYY-MM-DD) in the ctx time zone. */
  day: string;
  /** Exact instant for timed tasks; null for all-day tasks. */
  at: string | null;
};

function validateRange(fromDay: string, toDay: string): void {
  if (!isDateString(fromDay) || !isDateString(toDay) || toDay < fromDay) {
    throw new ServiceError("invalid", "Enter a valid date range");
  }
  if (addDays(fromDay, MAX_RANGE_DAYS) < toDay) {
    throw new ServiceError("invalid", `Date range is too long (at most ${MAX_RANGE_DAYS} days)`);
  }
}

/** Tasks (all-day and timed) due on any day in the inclusive range, ordered by day then time. */
export function calendarTasks(ctx: Ctx, fromDay: string, toDay: string): CalendarTask[] {
  validateRange(fromDay, toDay);
  const fromWindow = addDays(fromDay, -1);
  const toWindow = addDays(toDay, 1);
  const fromIso = zonedTimeToUtc(fromWindow, "00:00", ctx.tz).toISOString();
  const toIso = zonedTimeToUtc(addDays(toDay, 2), "00:00", ctx.tz).toISOString();
  const rows = ctx.db
    .select()
    .from(A)
    .where(
      and(
        liveTask,
        sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`,
        isNotNull(A.dueAt),
        or(
          and(sql`length(${A.dueAt}) = 10`, gte(A.dueAt, fromWindow), lt(A.dueAt, addDays(toWindow, 1))),
          and(sql`length(${A.dueAt}) > 10`, gte(A.dueAt, fromIso), lt(A.dueAt, toIso)),
        ),
      ),
    )
    .orderBy(asc(A.dueAt))
    .all();
  const rc = loadReadContext(ctx, rows);
  const items: CalendarTask[] = [];
  for (const row of rows) {
    const day = dueDay(row.dueAt, ctx.tz);
    if (!day || day < fromDay || day > toDay) continue;
    const task = toTaskCard(ctx, row, rc);
    items.push({
      ...task,
      day,
      at: row.dueAt && !isDateOnly(row.dueAt) ? row.dueAt : null,
    });
  }
  items.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      (a.at ?? "").localeCompare(b.at ?? "") ||
      (a.title ?? "").localeCompare(b.title ?? ""),
  );
  return items;
}

/** Moves a task to another local day, keeping the wall-clock time of a timed task. */
export function moveTaskToDay(ctx: Ctx, idOrIdentifier: string, day: string): Task {
  if (!isDateString(day)) throw new ServiceError("invalid", "Enter a valid date");
  const task = getTask(ctx, idOrIdentifier);
  if (!task) throw new ServiceError("not_found", "Task not found");
  if (task.completedAt) throw new ServiceError("invalid", "Completed tasks cannot be moved");
  const timedDue = task.dueAt && !isDateOnly(task.dueAt) ? task.dueAt : null;
  let dueAt = day;
  if (timedDue) {
    const p = zonedParts(new Date(timedDue), ctx.tz);
    const time = `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
    dueAt = zonedTimeToUtc(day, time, ctx.tz).toISOString();
  }
  return updateTask(ctx, task.id, { dueAt });
}
