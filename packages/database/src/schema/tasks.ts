import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  date,
  index,
  integer,
  pgTable as t,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { boardStages } from "./boardStages";
import { boards } from "./boards";
import { createdAt, softDelete, timestamp, updatedAt } from "./columns";
import { users } from "./users";

export const TASK_STATUSES = ["open", "done"] as const;
export const TASK_PRIORITIES = ["none", "low", "normal", "high"] as const;

export const tasks = t(
  "tasks",
  {
    id: text("id").primaryKey(),
    /** Nullable: no field is required; displays fall back to "Untitled task". */
    title: text("title"),
    notes: text("notes"),
    /** The board's counter assigned it; `${board.key}-${number}` is the task's identifier. */
    number: integer("number").notNull(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    /** Top-level tasks always have one; a subtask follows its parent and stores null. */
    stageId: text("stage_id").references(() => boardStages.id, { onDelete: "set null" }),
    status: text("status").notNull().default("open"), // open | done
    priority: text("priority").notNull().default("none"), // none | low | normal | high
    /** All-day due date (`YYYY-MM-DD`); never set together with `dueAt`. */
    dueDate: date("due_date"),
    /** Exact due instant; never set together with `dueDate`. */
    dueAt: timestamp("due_at"),
    /** Minutes before the due instant (09:00 local for an all-day task) to remind; null = no reminder. */
    remindOffset: integer("remind_offset"),
    /** Stamp of the fired reminder, so a crash or rerun never fires one twice. */
    remindedAt: timestamp("reminded_at"),
    /** When the owner confirmed the fired reminder; null while it is still unconfirmed on Home. */
    reminderSeenAt: timestamp("reminder_seen_at"),
    /** Rules: daily, weekdays, weekly, monthly, yearly, "every N days/weeks". */
    recurrence: text("recurrence"),
    /** The intended day of month for monthly/yearly rules, so Jan 31 does not drift to Feb 28. */
    recurrenceDay: integer("recurrence_day"),
    /**
     * The intended wall clock (HH:mm in the workspace zone) of a timed recurrence. A step onto a
     * spring-forward gap fires at the first existing instant (02:30 -> 03:30) without replacing the
     * intended clock, so the following occurrences return to 02:30.
     */
    recurrenceClock: text("recurrence_clock"),
    /** Any depth. A subtask follows its parent's board and has no stage. */
    parentTaskId: text("parent_task_id").references((): AnyPgColumn => tasks.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    completedAt: timestamp("completed_at"),
    /** Assigned person; null = unassigned. Accounts are never deleted, only disabled. */
    assigneeId: text("assignee_id").references(() => users.id),
    /** When the current assignee was set; null when unassigned. */
    assignedAt: timestamp("assigned_at"),
    /** Actor label ("bob", "token:claude") who made the current assignment; null when unassigned. */
    assignedBy: text("assigned_by"),
    /** When the assignee opened or dismissed the assignment notice; set to assignedAt on self-assign. */
    assignmentSeenAt: timestamp("assignment_seen_at"),
    /** Actor label of the creator (username or token name). */
    createdBy: text("created_by"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    /** The occurrence this task spawned on completion; a second completion never spawns another. */
    nextTaskId: text("next_task_id"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("tasks_board_idx").on(tbl.boardId, tbl.stageId, tbl.position),
    check("tasks_status_check", sql`${tbl.status} in ('open', 'done')`),
    check("tasks_priority_check", sql`${tbl.priority} in ('none', 'low', 'normal', 'high')`),
    check("tasks_due_check", sql`not (${tbl.dueDate} is not null and ${tbl.dueAt} is not null)`),
    check(
      "tasks_assignment_check",
      sql`(${tbl.assigneeId} is not null) or (${tbl.assignedAt} is null and ${tbl.assignedBy} is null and ${tbl.assignmentSeenAt} is null)`,
    ),
    index("tasks_assignee_open_idx")
      .on(tbl.assigneeId, tbl.createdAt)
      .where(sql`${tbl.deletedAt} is null and ${tbl.status} = 'open'`),
    /** Numbers are unique per board and never reused, so a soft-deleted task keeps its own. */
    uniqueIndex("tasks_board_number_unique").on(tbl.boardId, tbl.number),
    index("tasks_parent_idx").on(tbl.parentTaskId, tbl.position),
    index("tasks_due_idx").on(tbl.status, tbl.dueAt),
    /** Home groups and the calendar window range over a due date; the live-only indexes keep them off a table scan. */
    index("tasks_due_live_idx").on(tbl.dueAt).where(sql`${tbl.deletedAt} is null`),
    index("tasks_due_date_live_idx").on(tbl.dueDate).where(sql`${tbl.deletedAt} is null`),
    index("tasks_status_completed_idx").on(tbl.status, tbl.completedAt),
    index("tasks_remind_idx")
      .on(tbl.remindOffset)
      .where(
        sql`${tbl.remindOffset} IS NOT NULL AND ${tbl.remindedAt} IS NULL AND ${tbl.status} = 'open' AND ${tbl.deletedAt} IS NULL`,
      ),
    index("tasks_unconfirmed_reminder_idx")
      .on(tbl.remindedAt)
      .where(
        sql`${tbl.remindedAt} is not null and ${tbl.reminderSeenAt} is null and ${tbl.status} = 'open' and ${tbl.deletedAt} is null`,
      ),
    index("tasks_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("tasks_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);
