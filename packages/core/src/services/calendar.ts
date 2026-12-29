import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, isNotNull, isNull, or, sql } from "drizzle-orm";
import { type Ctx, snapshot, tx } from "../ctx";
import { addDays, dueDay, isDateOnly, isDateString, zonedParts, zonedTimeToUtc } from "../time";
import { lockTask } from "./locks";
import { assigneeFilterSql } from "./queries";
import { dueFieldsOf, loadReadContext, type Task, type TaskCard, taskDto, toTaskCard } from "./shared";
import { updateTaskInTx } from "./tasks";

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
export async function calendarTasks(
  ctx: Ctx,
  fromDay: string,
  toDay: string,
  filters: { assigneeId?: string | string[] } = {},
): Promise<CalendarTask[]> {
  validateRange(fromDay, toDay);
  return await snapshot(ctx, (ctx) => readCalendar(ctx, fromDay, toDay, filters));
}

async function readCalendar(
  ctx: Ctx,
  fromDay: string,
  toDay: string,
  filters: { assigneeId?: string | string[] },
): Promise<CalendarTask[]> {
  const fromWindow = addDays(fromDay, -1);
  const toWindow = addDays(toDay, 1);
  const fromIso = zonedTimeToUtc(fromWindow, "00:00", ctx.tz).toISOString();
  const toIso = zonedTimeToUtc(addDays(toDay, 2), "00:00", ctx.tz).toISOString();
  const assigneeWhere = assigneeFilterSql(ctx, filters.assigneeId);
  const rows = await ctx.db
    .select()
    .from(A)
    .where(
      and(
        liveTask,
        sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`,
        assigneeWhere,
        or(
          and(
            isNotNull(A.dueDate),
            sql`${A.dueDate} >= ${fromWindow}::date`,
            sql`${A.dueDate} < ${addDays(toWindow, 1)}::date`,
          ),
          and(
            isNotNull(A.dueAt),
            sql`${A.dueAt} >= ${fromIso}::timestamptz`,
            sql`${A.dueAt} < ${toIso}::timestamptz`,
          ),
        ),
      ),
    )
    .orderBy(
      sql`coalesce(${A.dueDate}::text, to_char(${A.dueAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) collate "C" asc`,
      asc(A.createdAt),
      sql`${A.id} collate "C" asc`,
    );
  const rc = await loadReadContext(ctx, rows);
  const items: CalendarTask[] = [];
  for (const row of rows) {
    const due = dueFieldsOf(row);
    const day = dueDay(due.dueAt, ctx.tz);
    if (!day || day < fromDay || day > toDay) continue;
    const task = toTaskCard(ctx, row, rc);
    items.push({
      ...task,
      day,
      at: due.dueAt && !isDateOnly(due.dueAt) ? due.dueAt : null,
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
export async function moveTaskToDay(ctx: Ctx, idOrIdentifier: string, day: string): Promise<Task> {
  if (!isDateString(day)) throw new ServiceError("invalid", "Enter a valid date");
  return await tx(ctx, async (ctx) => {
    const row = await lockTask(ctx, idOrIdentifier);
    if (row.completedAt) throw new ServiceError("invalid", "Completed tasks cannot be moved");
    const due = dueFieldsOf(row);
    const timedDue = due.dueAt && !isDateOnly(due.dueAt) ? due.dueAt : null;
    const recurringTimed = timedDue && row.recurrence && row.recurrenceClock;
    let dueAt = day;
    if (timedDue && !recurringTimed) {
      const p = zonedParts(new Date(timedDue), ctx.tz);
      const time = `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
      dueAt = zonedTimeToUtc(day, time, ctx.tz).toISOString();
    }
    return await taskDto(ctx, await updateTaskInTx(ctx, row.id, { dueAt }, { before: row }));
  });
}
