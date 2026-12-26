import * as schema from "@taskboard/database/schema";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { reminderInstant } from "../recurrence";
import { logActivity } from "./activity";
import { type Task, taskDto } from "./shared";
import { resolveTaskId } from "./taskRows";

const A = schema.tasks;
const liveTask = isNull(A.deletedAt);

/**
 * Fires every open reminder whose time has come and returns the fired tasks. The stamp
 * (`remindedAt`) is written atomically with the condition that it is still null, so a crash or a
 * rerun can never fire the same reminder twice.
 */
export function fireDueReminders(ctx: Ctx, at: Date): Task[] {
  const iso = at.toISOString();
  const due = ctx.db
    .select()
    .from(A)
    .where(
      and(
        liveTask,
        sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`,
        eq(A.status, "open"),
        isNull(A.remindedAt),
        isNotNull(A.remindOffset),
        isNotNull(A.dueAt),
      ),
    )
    .all();
  const firedTasks: Task[] = [];
  for (const row of due) {
    const instant = reminderInstant(row.dueAt, row.remindOffset, ctx.tz);
    if (!instant || instant.getTime() > at.getTime()) continue;
    const fired = tx(ctx, () => {
      const changes = ctx.db
        .update(A)
        .set({ remindedAt: iso })
        .where(and(eq(A.id, row.id), liveTask, isNull(A.remindedAt), eq(A.status, "open")))
        .run().changes;
      if (!changes) return null;
      const fresh = ctx.db.select().from(A).where(eq(A.id, row.id)).get();
      if (!fresh) return null;
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "reminder" });
      logActivity(ctx, {
        taskId: row.id,
        boardId: row.boardId,
        action: "task.reminded",
        details: { remindedAt: iso },
      });
      return taskDto(ctx, fresh);
    });
    if (fired) firedTasks.push(fired);
  }
  return firedTasks;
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
  const instant = reminderInstant(dueAt, remindOffset, ctx.tz);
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
  const nextRemind = reminderInstant(nextDueAt, nextRemindOffset, ctx.tz)?.toISOString() ?? null;
  const prevRemind = reminderInstant(before.dueAt, before.remindOffset, ctx.tz)?.toISOString() ?? null;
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
export function confirmReminders(ctx: Ctx, ids: string[]): string[] {
  return tx(ctx, () => {
    const resolved = [...new Set(ids.map((id) => resolveTaskId(ctx, id)))];
    const confirmed: string[] = [];
    const nowIso = ctx.now().toISOString();
    for (const id of resolved) {
      const row = ctx.db.select().from(A).where(eq(A.id, id)).get();
      if (!row || row.deletedAt || !row.remindedAt || row.reminderSeenAt) continue;
      ctx.db
        .update(A)
        .set({ reminderSeenAt: nowIso, updatedAt: nowIso })
        .where(and(eq(A.id, id), isNull(A.reminderSeenAt)))
        .run();
      emitChange(ctx, {
        entity: "task",
        id: row.id,
        boardId: row.boardId,
        action: "reminder_confirmed",
      });
      confirmed.push(row.id);
    }
    return confirmed;
  });
}
