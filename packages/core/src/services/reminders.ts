import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { reminderInstant } from "../recurrence";
import { logActivity } from "./activity";
import { onActiveBoard } from "./boardAccess";
import { lockTasks } from "./locks";
import { reminderRecipientSql } from "./recipients";
import { dueFieldsOf, type Task, tasksDto } from "./shared";
import { resolveTaskId } from "./taskRows";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

export type FiredReminder = { task: Task; recipientId: string | null };

/**
 * Fires every open reminder whose time has come and returns the fired tasks with their current
 * recipient. Each task is locked and checked again before its stamp (`remindedAt`) is written, so a
 * reminder never fires twice, nor for a task that was completed or moved to another day meanwhile.
 */
export async function fireDueReminders(ctx: Ctx, at: Date): Promise<FiredReminder[]> {
  const iso = at.toISOString();
  const due = await ctx.ws
    .select()
    .from(A)
    .where(
      and(
        liveTask,
        onActiveBoard(ctx, A.boardId),
        eq(A.status, "open"),
        isNull(A.remindedAt),
        isNotNull(A.remindOffset),
        or(isNotNull(A.dueDate), isNotNull(A.dueAt)),
      ),
    )
    .orderBy(asc(A.createdAt), sql`${A.id} collate "C" asc`);
  const firedRows: Array<{ row: typeof A.$inferSelect; recipient: string | null }> = [];
  for (const row of due) {
    const instant = reminderInstant(dueFieldsOf(row).dueAt, row.remindOffset, ctx.workspace.timezone);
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
        const freshInstant = reminderInstant(
          dueFieldsOf(fresh).dueAt,
          fresh.remindOffset,
          ctx.workspace.timezone,
        );
        if (!freshInstant || freshInstant.getTime() > at.getTime()) return null;
        const result = await ctx.ws
          .update(A)
          .set({ remindedAt: iso })
          .where(and(eq(A.id, row.id), onActiveBoard(ctx, A.boardId)));
        if (!result.rowCount) return null;
        const [recipientRow] = await ctx.ws
          .select({ recipient: reminderRecipientSql(ctx, A) })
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
        const [updated] = await ctx.ws.select().from(A).where(eq(A.id, row.id)).limit(1);
        return updated ? { row: updated, recipient: recipientRow?.recipient ?? null } : null;
      });
    } catch (err) {
      // Archived in the middle: the rest waits until it is brought back.
      if (err instanceof ServiceError && err.code === "workspace_archived") break;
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
  const instant = reminderInstant(dueAt, remindOffset, ctx.workspace.timezone);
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
  const nextRemind =
    reminderInstant(nextDueAt, nextRemindOffset, ctx.workspace.timezone)?.toISOString() ?? null;
  const prevRemind =
    reminderInstant(before.dueAt, before.remindOffset, ctx.workspace.timezone)?.toISOString() ?? null;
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
    const recipientRows = await ctx.ws
      .select({ id: A.id, recipient: reminderRecipientSql(ctx, A) })
      .from(A)
      .where(inArray(A.id, unique));
    const recipients = new Map(recipientRows.map((row) => [row.id, row.recipient]));
    const confirmed: string[] = [];
    const nowIso = ctx.now().toISOString();
    for (const id of unique) {
      const row = rows.get(id);
      if (!row || row.deletedAt || !row.remindedAt || row.reminderSeenAt) continue;
      if (recipients.get(id) !== userId) continue;
      await ctx.ws.update(A).set({ reminderSeenAt: nowIso, updatedAt: nowIso }).where(eq(A.id, id));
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
