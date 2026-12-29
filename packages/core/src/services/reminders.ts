import * as schema from "@taskboard/database/schema";
import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type Ctx, emitChange, tx } from "../ctx";
import { reminderInstant } from "../recurrence";
import { logActivity } from "./activity";
import { lockTasks } from "./locks";
import { dueFieldsOf, type Task, tasksDto } from "./shared";
import { resolveTaskId } from "./taskRows";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

/**
 * The one recipient of a task's reminder: an enabled assignee, else an enabled creator, else the
 * installation owner. Shared by Home, the sidebar count, confirming and live delivery.
 */
export function reminderRecipientSql(
  assigneeId: AnyPgColumn | SQL,
  createdByUserId: AnyPgColumn | SQL,
): SQL<string | null> {
  return sql<string | null>`coalesce(
    (select u.id from users u where u.id = ${assigneeId} and u.disabled_at is null),
    (select u.id from users u where u.id = ${createdByUserId} and u.disabled_at is null),
    (select u.id from users u where u.role = 'owner')
  )`;
}

export type FiredReminder = { task: Task; recipientId: string | null };

/**
 * Fires every open reminder whose time has come and returns the fired tasks with their current
 * recipient. Each task is locked and checked again before its stamp (`remindedAt`) is written, so a
 * reminder never fires twice, nor for a task that was completed or moved to another day meanwhile.
 */
export async function fireDueReminders(ctx: Ctx, at: Date): Promise<FiredReminder[]> {
  const iso = at.toISOString();
  const onActiveBoard = sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`;
  const due = await ctx.db
    .select()
    .from(A)
    .where(
      and(
        liveTask,
        onActiveBoard,
        eq(A.status, "open"),
        isNull(A.remindedAt),
        isNotNull(A.remindOffset),
        or(isNotNull(A.dueDate), isNotNull(A.dueAt)),
      ),
    )
    .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`);
  const firedRows: Array<{ row: typeof A.$inferSelect; recipient: string | null }> = [];
  for (const row of due) {
    const instant = reminderInstant(dueFieldsOf(row).dueAt, row.remindOffset, ctx.sharedTz);
    if (!instant || instant.getTime() > at.getTime()) continue;
    let after: { row: typeof A.$inferSelect; recipient: string | null } | null;
    try {
      after = await tx(ctx, async (ctx) => {
        const fresh = (await lockTasks(ctx, [row.id])).get(row.id);
        if (
          !fresh ||
          fresh.deletedAt ||
          fresh.status !== "open" ||
          fresh.remindedAt ||
          fresh.remindOffset === null
        ) {
          return null;
        }
        const freshInstant = reminderInstant(dueFieldsOf(fresh).dueAt, fresh.remindOffset, ctx.sharedTz);
        if (!freshInstant || freshInstant.getTime() > at.getTime()) return null;
        const result = await ctx.db
          .update(A)
          .set({ remindedAt: iso })
          .where(and(eq(A.id, row.id), onActiveBoard));
        if (!result.rowCount) return null;
        const [recipientRow] = await ctx.db
          .select({ recipient: reminderRecipientSql(A.assigneeId, A.createdByUserId) })
          .from(A)
          .where(eq(A.id, row.id))
          .limit(1);
        emitChange(ctx, {
          entity: "task",
          id: row.id,
          boardId: fresh.boardId,
          action: "reminder",
          ...(recipientRow?.recipient ? { audience: { userIds: [recipientRow.recipient] } } : {}),
        });
        await logActivity(ctx, {
          taskId: row.id,
          boardId: fresh.boardId,
          action: "task.reminded",
          details: { remindedAt: iso },
        });
        const [updated] = await ctx.db.select().from(A).where(eq(A.id, row.id)).limit(1);
        return updated ? { row: updated, recipient: recipientRow?.recipient ?? null } : null;
      });
    } catch (err) {
      try {
        if (ctx.onError) ctx.onError("reminder failed", err);
        else console.error("reminder failed", err);
      } catch {
        // A failing error reporter must not stop the other reminders.
      }
      continue;
    }
    if (after) firedRows.push(after);
  }
  const tasks = await tasksDto(
    ctx,
    firedRows.map((item) => item.row),
  );
  return tasks.map((task, index) => ({ task, recipientId: firedRows[index]?.recipient ?? null }));
}

export type ReminderState = { remindedAt: string | null; reminderSeenAt: string | null };

/**
 * Reminder stamps for a reminder being set to this due time and offset now: a time that has already
 * passed is marked fired and seen so it never goes off, otherwise it starts pending.
 */
export function reminderStateFor(
  ctx: Ctx,
  dueAt: string | null,
  remindOffset: number | null,
  now: Date = ctx.now(),
): ReminderState {
  const instant = reminderInstant(dueAt, remindOffset, ctx.sharedTz);
  if (instant && instant.getTime() < now.getTime()) {
    const nowIso = now.toISOString();
    return { remindedAt: nowIso, reminderSeenAt: nowIso };
  }
  return { remindedAt: null, reminderSeenAt: null };
}

/**
 * Reminder stamps after an explicit due/reminder edit; null when nothing changes. A different
 * reminder time is treated as newly set, while an unchanged one clears an unconfirmed reminder.
 */
export function reminderStateAfterEdit(
  ctx: Ctx,
  before: {
    dueAt: string | null;
    remindOffset: number | null;
    remindedAt: string | null;
    reminderSeenAt: string | null;
  },
  nextDueAt: string | null,
  nextRemindOffset: number | null,
  now: Date = ctx.now(),
): ReminderState | null {
  const nextRemind = reminderInstant(nextDueAt, nextRemindOffset, ctx.sharedTz)?.toISOString() ?? null;
  const prevRemind = reminderInstant(before.dueAt, before.remindOffset, ctx.sharedTz)?.toISOString() ?? null;
  if (nextRemind === null || nextRemind !== prevRemind) {
    return reminderStateFor(ctx, nextDueAt, nextRemindOffset, now);
  }
  if (before.remindedAt && !before.reminderSeenAt) {
    return { remindedAt: before.remindedAt, reminderSeenAt: now.toISOString() };
  }
  return null;
}

/**
 * Confirms (dismisses from the missed-reminder block) one or more fired reminders. Confirming is
 * idempotent; each newly confirmed task emits a change event. Returns the ids that changed.
 */
export async function confirmReminders(ctx: Ctx, ids: string[]): Promise<string[]> {
  return tx(ctx, async (ctx) => {
    const resolved: string[] = [];
    for (const id of ids) resolved.push(await resolveTaskId(ctx, id));
    const unique = [...new Set(resolved)];
    const rows = await lockTasks(ctx, unique);
    if (!ctx.userId) return [];
    const userId = ctx.userId;
    const recipientRows = await ctx.db
      .select({ id: A.id, recipient: reminderRecipientSql(A.assigneeId, A.createdByUserId) })
      .from(A)
      .where(inArray(A.id, unique));
    const recipients = new Map(recipientRows.map((row) => [row.id, row.recipient]));
    const confirmed: string[] = [];
    const nowIso = ctx.now().toISOString();
    for (const id of unique) {
      const row = rows.get(id);
      if (!row || row.deletedAt || !row.remindedAt || row.reminderSeenAt) continue;
      if (recipients.get(id) !== userId) continue;
      await ctx.db.update(A).set({ reminderSeenAt: nowIso, updatedAt: nowIso }).where(eq(A.id, id));
      emitChange(ctx, {
        entity: "task",
        id: row.id,
        boardId: row.boardId,
        action: "reminder_confirmed",
        audience: { userIds: [userId] },
      });
      confirmed.push(row.id);
    }
    return confirmed;
  });
}
