import * as schema from "@taskboard/database/schema";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { type Ctx, snapshot } from "../ctx";
import { addDays, dayKey, dueDay, zonedTimeToUtc } from "../time";
import { loadCommentMentions, type TaskMentionRef } from "./mentions";
import { newestOpenQuestionsByTask, type QuestionRow } from "./questions";
import { reminderRecipientSql } from "./reminders";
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
  assignedToYou: number;
};

export type HomeQuestion = { comment: QuestionRow & { mentions: TaskMentionRef[] }; task: HomeTask };

export type HomeTaskGroups = {
  overdue: HomeTask[];
  today: HomeTask[];
  upcoming: HomeTask[];
  noDate: HomeTask[];
  doneToday: HomeTask[];
  /** Fired reminders the current recipient has not confirmed yet, oldest reminder first. */
  reminders: HomeTask[];
  /** Open tasks assigned to the caller with an unseen assignment notice, newest first. */
  assignedToYou: HomeTask[];
  /** Newest open question per task waiting on the caller, newest question first. */
  needsYou: HomeQuestion[];
  /** True totals for each group before `noDate` and `doneToday` are capped. */
  counts: HomeTaskCounts;
};

/**
 * The Home groups across boards as card-shaped rows (no notes): overdue, today, the next 7 days,
 * open undated top-level tasks plus undated subtasks assigned to me, and tasks completed today.
 * `noDate` and `doneToday` are capped at 20 newest first; `counts` carries the true totals. Day
 * boundaries use `ctx.tz` so a task due at 23:30 local lands on that local day rather than the UTC one.
 */
export async function homeTaskGroups(ctx: Ctx, asOf: Date = ctx.now()): Promise<HomeTaskGroups> {
  return await snapshot(ctx, (ctx) => readHome(ctx, asOf));
}

async function readHome(ctx: Ctx, asOf: Date): Promise<HomeTaskGroups> {
  const tz = ctx.tz;
  const today = dayKey(asOf, tz);
  const in7 = addDays(today, 7);
  const nowIso = asOf.toISOString();
  const startToday = zonedTimeToUtc(today, "00:00", tz).toISOString();
  const startTomorrow = zonedTimeToUtc(addDays(today, 1), "00:00", tz).toISOString();
  const startIn8 = zonedTimeToUtc(addDays(today, 8), "00:00", tz).toISOString();
  const activeBoard = sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`;
  const mineOrUnassigned = ctx.userId
    ? sql`(${A.assigneeId} = ${ctx.userId} or ${A.assigneeId} is null)`
    : sql`true`;

  const readOpen = async (where: ReturnType<typeof sql>) =>
    ctx.db
      .select()
      .from(A)
      .where(and(liveTask, activeBoard, eq(A.status, "open"), mineOrUnassigned, where))
      .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`);

  const overdue = await readOpen(
    sql`((${A.dueDate} is not null and ${A.dueDate} < ${today}::date) or (${A.dueAt} is not null and ${A.dueAt} < ${nowIso}::timestamptz))`,
  );
  const todayRows = await readOpen(
    sql`((${A.dueDate} is not null and ${A.dueDate} = ${today}::date) or (${A.dueAt} is not null and ${A.dueAt} >= ${nowIso}::timestamptz and ${A.dueAt} < ${startTomorrow}::timestamptz))`,
  );
  const upcoming = await readOpen(
    sql`((${A.dueDate} is not null and ${A.dueDate} > ${today}::date and ${A.dueDate} <= ${in7}::date) or (${A.dueAt} is not null and ${A.dueAt} >= ${startTomorrow}::timestamptz and ${A.dueAt} < ${startIn8}::timestamptz))`,
  );
  const noDateWhere = and(
    liveTask,
    activeBoard,
    eq(A.status, "open"),
    mineOrUnassigned,
    isNull(A.dueAt),
    isNull(A.dueDate),
    ctx.userId ? or(isNull(A.parentTaskId), eq(A.assigneeId, ctx.userId)) : isNull(A.parentTaskId),
  );
  const noDate = await ctx.db
    .select()
    .from(A)
    .where(noDateWhere)
    .orderBy(desc(A.createdAt), sql`${A.id} collate "C" desc`)
    .limit(CAPPED_GROUP_LIMIT);
  const [noDateCount] = await ctx.db.select({ n: sql<number>`count(*)` }).from(A).where(noDateWhere);
  const noDateTotal = noDateCount?.n ?? 0;
  const doneTodayWhere = and(
    liveTask,
    activeBoard,
    eq(A.status, "done"),
    mineOrUnassigned,
    sql`${A.completedAt} >= ${startToday}::timestamptz`,
    sql`${A.completedAt} < ${startTomorrow}::timestamptz`,
  );
  const doneToday = await ctx.db
    .select()
    .from(A)
    .where(doneTodayWhere)
    .orderBy(desc(A.completedAt), sql`${A.id} collate "C" desc`)
    .limit(CAPPED_GROUP_LIMIT);
  const [doneTodayCount] = await ctx.db.select({ n: sql<number>`count(*)` }).from(A).where(doneTodayWhere);
  const doneTodayTotal = doneTodayCount?.n ?? 0;

  const reminderRows = await ctx.db
    .select()
    .from(A)
    .where(
      and(
        liveTask,
        activeBoard,
        eq(A.status, "open"),
        isNotNull(A.remindedAt),
        isNull(A.reminderSeenAt),
        ctx.userId
          ? sql`${reminderRecipientSql(A.assigneeId, A.createdByUserId)} = ${ctx.userId}`
          : sql`false`,
      ),
    )
    .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`);
  const assignedWhere = ctx.userId
    ? and(
        liveTask,
        activeBoard,
        eq(A.status, "open"),
        eq(A.assigneeId, ctx.userId),
        isNull(A.assignmentSeenAt),
      )
    : undefined;
  const assignedRows = assignedWhere
    ? await ctx.db
        .select()
        .from(A)
        .where(assignedWhere)
        .orderBy(desc(A.assignedAt), desc(A.createdAt), sql`${A.id} collate "C" desc`)
        .limit(CAPPED_GROUP_LIMIT)
    : [];
  const [assignedCount] = assignedWhere
    ? await ctx.db.select({ n: sql<number>`count(*)` }).from(A).where(assignedWhere)
    : [{ n: 0 }];
  const questionRows = await newestOpenQuestionsByTask(ctx);
  const questionMentions = await loadCommentMentions(
    ctx,
    questionRows.map((item) => item.comment.id),
  );
  const allRows = [...overdue, ...todayRows, ...upcoming, ...noDate, ...doneToday];
  const readRows = new Map<string, TaskRow>();
  for (const row of [
    ...allRows,
    ...reminderRows,
    ...assignedRows,
    ...questionRows.map((item) => item.task),
  ]) {
    readRows.set(row.id, row);
  }
  const readList = [...readRows.values()];
  const rc = await loadReadContext(ctx, readList);
  const boardNames = new Map(
    (await ctx.db.select({ id: schema.boards.id, name: schema.boards.name }).from(schema.boards)).map((b) => [
      b.id,
      b.name,
    ]),
  );
  const parentIds = [
    ...new Set(readList.map((r) => r.parentTaskId).filter((id): id is string => Boolean(id))),
  ];
  const parentTitles = new Map<string, string | null>();
  for (let i = 0; i < parentIds.length; i += 500) {
    const chunk = parentIds.slice(i, i + 500);
    for (const row of await ctx.db.select({ id: A.id, title: A.title }).from(A).where(inArray(A.id, chunk))) {
      parentTitles.set(row.id, row.title);
    }
  }

  const home = (row: TaskRow): HomeTask => ({
    ...toTaskCard(ctx, row, rc),
    boardName: boardNames.get(row.boardId) ?? "Board",
    parentTitle: row.parentTaskId ? (parentTitles.get(row.parentTaskId) ?? null) : null,
  });
  type DueKey = { day: string; time: number };
  const dueKeys = new Map<HomeTask, DueKey>();
  const dueKeyOf = (task: HomeTask): DueKey => {
    let key = dueKeys.get(task);
    if (!key) {
      key = {
        day: dueDay(task.dueAt, tz) ?? "",
        time: task.dueHasTime ? Date.parse(task.dueAt ?? "") : Number.NaN,
      };
      dueKeys.set(task, key);
    }
    return key;
  };
  const sortByDue = (tasks: HomeTask[]): void => {
    if (tasks.length < 2) return;
    const entries = tasks.map((task) => ({ task, key: dueKeyOf(task) }));
    entries.sort((a, b) => {
      if (a.key.day !== b.key.day) return a.key.day.localeCompare(b.key.day);
      if (a.task.dueHasTime !== b.task.dueHasTime) return a.task.dueHasTime ? 1 : -1;
      if (
        a.task.dueHasTime &&
        !Number.isNaN(a.key.time) &&
        !Number.isNaN(b.key.time) &&
        a.key.time !== b.key.time
      ) {
        return a.key.time - b.key.time;
      }
      return (a.task.title ?? "").localeCompare(b.task.title ?? "");
    });
    for (let i = 0; i < tasks.length; i++) {
      const entry = entries[i];
      if (entry) tasks[i] = entry.task;
    }
  };
  const out: HomeTaskGroups = {
    overdue: overdue.map(home),
    today: todayRows.map(home),
    upcoming: upcoming.map(home),
    noDate: noDate.map(home),
    doneToday: doneToday.map(home),
    reminders: reminderRows.map(home),
    assignedToYou: assignedRows.map(home),
    needsYou: questionRows.map((item) => ({
      comment: {
        ...item.comment,
        mentions: questionMentions.get(item.comment.id) ?? [],
      },
      task: home(item.task),
    })),
    counts: { overdue: 0, today: 0, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 0 },
  };
  sortByDue(out.reminders);
  out.needsYou.sort((a, b) => b.comment.createdAt.localeCompare(a.comment.createdAt));
  for (const group of ["overdue", "today", "upcoming"] as const) {
    sortByDue(out[group]);
  }
  out.noDate.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  out.doneToday.sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  out.counts = {
    overdue: out.overdue.length,
    today: out.today.length,
    upcoming: out.upcoming.length,
    noDate: Number(noDateTotal),
    doneToday: Number(doneTodayTotal),
    assignedToYou: Number(assignedCount?.n ?? 0),
  };
  return out;
}
