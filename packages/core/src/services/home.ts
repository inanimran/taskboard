import * as schema from "@taskboard/database/schema";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { addDays, dayKey, zonedTimeToUtc } from "../time";
import { loadCommentMentions, type TaskMentionRef } from "./mentions";
import { newestOpenQuestionsByTask, type QuestionRow } from "./questions";
import { loadReadContext, type TaskCard, type TaskRow, toTaskCard } from "./shared";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);
const CAPPED_GROUP_LIMIT = 20;

export type HomeTask = TaskCard & { boardName: string; parentTitle: string | null };

export type HomeTaskCounts = {
  overdue: number;
  today: number;
  upcoming: number;
  noDate: number;
  doneToday: number;
};

export type HomeQuestion = { comment: QuestionRow & { mentions: TaskMentionRef[] }; task: HomeTask };

export type HomeTaskGroups = {
  overdue: HomeTask[];
  today: HomeTask[];
  upcoming: HomeTask[];
  noDate: HomeTask[];
  doneToday: HomeTask[];
  /** Fired reminders the owner has not confirmed yet, oldest reminder first. */
  reminders: HomeTask[];
  /** Newest open question per task, newest question first. */
  needsYou: HomeQuestion[];
  /** True totals for each group before `noDate` and `doneToday` are capped. */
  counts: HomeTaskCounts;
};

/**
 * The Home groups across boards as card-shaped rows (no notes): overdue, today, the next 7 days,
 * open top-level tasks with no due date, and tasks completed today. `noDate` and `doneToday` are
 * capped at 20 newest first; `counts` carries the true totals. Day boundaries use `ctx.tz` so a
 * task due at 23:30 local lands on that local day rather than the UTC one.
 */
export function homeTaskGroups(ctx: Ctx, asOf: Date = ctx.now()): HomeTaskGroups {
  const tz = ctx.tz;
  const today = dayKey(asOf, tz);
  const in7 = addDays(today, 7);
  const nowIso = asOf.toISOString();
  const startToday = zonedTimeToUtc(today, "00:00", tz).toISOString();
  const startTomorrow = zonedTimeToUtc(addDays(today, 1), "00:00", tz).toISOString();
  const startIn8 = zonedTimeToUtc(addDays(today, 8), "00:00", tz).toISOString();
  const dateOnly = sql`length(${A.dueAt}) = 10`;
  const timed = sql`length(${A.dueAt}) > 10`;
  const activeBoard = sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`;

  const readOpen = (where: ReturnType<typeof sql>) =>
    ctx.db
      .select()
      .from(A)
      .where(and(liveTask, activeBoard, eq(A.status, "open"), where))
      .all();

  const overdue = readOpen(
    sql`${isNotNull(A.dueAt)} and ((${dateOnly} and ${A.dueAt} < ${today}) or (${timed} and ${A.dueAt} < ${nowIso}))`,
  );
  const todayRows = readOpen(
    sql`${isNotNull(A.dueAt)} and ((${dateOnly} and ${A.dueAt} = ${today}) or (${timed} and ${A.dueAt} >= ${nowIso} and ${A.dueAt} < ${startTomorrow}))`,
  );
  const upcoming = readOpen(
    sql`${isNotNull(A.dueAt)} and ((${dateOnly} and ${A.dueAt} > ${today} and ${A.dueAt} <= ${in7}) or (${timed} and ${A.dueAt} >= ${startTomorrow} and ${A.dueAt} < ${startIn8}))`,
  );
  const noDateWhere = and(
    liveTask,
    activeBoard,
    eq(A.status, "open"),
    isNull(A.dueAt),
    isNull(A.parentTaskId),
  );
  const noDate = ctx.db
    .select()
    .from(A)
    .where(noDateWhere)
    .orderBy(desc(A.createdAt))
    .limit(CAPPED_GROUP_LIMIT)
    .all();
  const noDateTotal = ctx.db.select({ n: sql<number>`count(*)` }).from(A).where(noDateWhere).get()?.n ?? 0;
  const doneTodayWhere = and(
    liveTask,
    activeBoard,
    eq(A.status, "done"),
    sql`${A.completedAt} >= ${startToday}`,
    sql`${A.completedAt} < ${startTomorrow}`,
  );
  const doneToday = ctx.db
    .select()
    .from(A)
    .where(doneTodayWhere)
    .orderBy(desc(A.completedAt))
    .limit(CAPPED_GROUP_LIMIT)
    .all();
  const doneTodayTotal =
    ctx.db.select({ n: sql<number>`count(*)` }).from(A).where(doneTodayWhere).get()?.n ?? 0;

  const reminderRows = ctx.db
    .select()
    .from(A)
    .where(
      and(liveTask, activeBoard, eq(A.status, "open"), isNotNull(A.remindedAt), isNull(A.reminderSeenAt)),
    )
    .all();
  const questionRows = newestOpenQuestionsByTask(ctx);
  const questionMentions = loadCommentMentions(
    ctx,
    questionRows.map((item) => item.comment.id),
  );
  const allRows = [...overdue, ...todayRows, ...upcoming, ...noDate, ...doneToday];
  const readRows = new Map<string, TaskRow>();
  for (const row of [...allRows, ...reminderRows, ...questionRows.map((item) => item.task)]) {
    readRows.set(row.id, row);
  }
  const readList = [...readRows.values()];
  const rc = loadReadContext(ctx, readList);
  const boardNames = new Map(
    ctx.db
      .select({ id: schema.boards.id, name: schema.boards.name })
      .from(schema.boards)
      .all()
      .map((b) => [b.id, b.name]),
  );
  const parentIds = [
    ...new Set(readList.map((r) => r.parentTaskId).filter((id): id is string => Boolean(id))),
  ];
  const parentTitles = new Map<string, string | null>();
  for (let i = 0; i < parentIds.length; i += 500) {
    const chunk = parentIds.slice(i, i + 500);
    for (const row of ctx.db.select({ id: A.id, title: A.title }).from(A).where(inArray(A.id, chunk)).all()) {
      parentTitles.set(row.id, row.title);
    }
  }

  const home = (row: TaskRow): HomeTask => ({
    ...toTaskCard(ctx, row, rc),
    boardName: boardNames.get(row.boardId) ?? "Board",
    parentTitle: row.parentTaskId ? (parentTitles.get(row.parentTaskId) ?? null) : null,
  });
  const byDue = (a: HomeTask, b: HomeTask) =>
    (a.dueAt ?? "").localeCompare(b.dueAt ?? "") || (a.title ?? "").localeCompare(b.title ?? "");
  const out: HomeTaskGroups = {
    overdue: overdue.map(home),
    today: todayRows.map(home),
    upcoming: upcoming.map(home),
    noDate: noDate.map(home),
    doneToday: doneToday.map(home),
    reminders: reminderRows.map(home),
    needsYou: questionRows.map((item) => ({
      comment: {
        ...item.comment,
        mentions: questionMentions.get(item.comment.id) ?? [],
      },
      task: home(item.task),
    })),
    counts: { overdue: 0, today: 0, upcoming: 0, noDate: 0, doneToday: 0 },
  };
  out.reminders.sort(byDue);
  out.needsYou.sort((a, b) => b.comment.createdAt.localeCompare(a.comment.createdAt));
  for (const group of ["overdue", "today", "upcoming"] as const) {
    out[group].sort(byDue);
  }
  out.noDate.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  out.doneToday.sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  out.counts = {
    overdue: out.overdue.length,
    today: out.today.length,
    upcoming: out.upcoming.length,
    noDate: Number(noDateTotal),
    doneToday: Number(doneTodayTotal),
  };
  return out;
}
