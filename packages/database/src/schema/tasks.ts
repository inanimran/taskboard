import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  primaryKey,
  pgTable as t,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { boardStages } from "./boardStages";
import { boards } from "./boards";
import { createdAt, softDelete, timestamp, updatedAt } from "./columns";
import { users } from "./users";
import { workspaceId } from "./workspaceId";

export const TASK_STATUSES = ["open", "done"] as const;
export const TASK_PRIORITIES = ["none", "low", "normal", "high"] as const;

export const tasks = t(
  "tasks",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    /** Nullable: no field is required; displays fall back to "Untitled task". */
    title: text("title"),
    notes: text("notes"),
    /** The board's counter assigned it; `${board.key}-${number}` is the task's identifier. */
    number: integer("number").notNull(),
    boardId: text("board_id").notNull(),
    /** Top-level tasks always have one; a subtask follows its parent and stores null. */
    stageId: text("stage_id"),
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
    parentTaskId: text("parent_task_id"),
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
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    foreignKey({
      name: "tasks_board_fk",
      columns: [tbl.workspaceId, tbl.boardId],
      foreignColumns: [boards.workspaceId, boards.id],
    }).onDelete("cascade"),
    /** The migration narrows this to `SET NULL (stage_id)`, which drizzle cannot express. */
    foreignKey({
      name: "tasks_stage_fk",
      columns: [tbl.workspaceId, tbl.stageId],
      foreignColumns: [boardStages.workspaceId, boardStages.id],
    }).onDelete("set null"),
    foreignKey({
      name: "tasks_parent_fk",
      columns: [tbl.workspaceId, tbl.parentTaskId],
      foreignColumns: [tbl.workspaceId, tbl.id],
    }).onDelete("cascade"),
    check("tasks_status_check", sql`${tbl.status} in ('open', 'done')`),
    check("tasks_priority_check", sql`${tbl.priority} in ('none', 'low', 'normal', 'high')`),
    check("tasks_due_check", sql`not (${tbl.dueDate} is not null and ${tbl.dueAt} is not null)`),
    check(
      "tasks_assignment_check",
      sql`(${tbl.assigneeId} is not null) or (${tbl.assignedAt} is null and ${tbl.assignedBy} is null and ${tbl.assignmentSeenAt} is null)`,
    ),
    /** Numbers are unique per board and never reused, so a soft-deleted task keeps its own. */
    uniqueIndex("tasks_board_number_unique").on(tbl.workspaceId, tbl.boardId, tbl.number),
    /** A board's cards in display order. */
    index("tasks_board_idx")
      .on(tbl.workspaceId, tbl.boardId, tbl.position, tbl.createdAt, sql`${tbl.id} collate "C"`)
      .where(sql`${tbl.deletedAt} is null and ${tbl.parentTaskId} is null`),
    /** The open counts beside each board. */
    index("tasks_board_open_idx")
      .on(tbl.workspaceId, tbl.boardId)
      .where(sql`${tbl.deletedAt} is null and ${tbl.parentTaskId} is null and ${tbl.status} = 'open'`),
    index("tasks_stage_idx")
      .on(tbl.workspaceId, tbl.stageId, tbl.position)
      .where(sql`${tbl.stageId} is not null`),
    /** Includes trashed subtasks: deleting a task for good looks for all of them. */
    index("tasks_parent_idx")
      .on(tbl.workspaceId, tbl.parentTaskId, tbl.position)
      .where(sql`${tbl.parentTaskId} is not null`),
    /** The board is only there so that counting open tasks per person needs nothing but the index. */
    index("tasks_assignee_open_idx")
      .on(tbl.workspaceId, tbl.assigneeId, tbl.createdAt, tbl.boardId)
      .where(sql`${tbl.deletedAt} is null and ${tbl.status} = 'open'`),
    /** Home's overdue, today and upcoming groups. */
    index("tasks_open_due_date_idx")
      .on(tbl.workspaceId, tbl.dueDate)
      .where(sql`${tbl.deletedAt} is null and ${tbl.status} = 'open' and ${tbl.dueDate} is not null`),
    index("tasks_open_due_at_idx")
      .on(tbl.workspaceId, tbl.dueAt)
      .where(sql`${tbl.deletedAt} is null and ${tbl.status} = 'open' and ${tbl.dueAt} is not null`),
    /** The calendar, which also shows completed tasks. */
    index("tasks_live_due_date_idx")
      .on(tbl.workspaceId, tbl.dueDate)
      .where(sql`${tbl.deletedAt} is null and ${tbl.dueDate} is not null`),
    index("tasks_live_due_at_idx")
      .on(tbl.workspaceId, tbl.dueAt)
      .where(sql`${tbl.deletedAt} is null and ${tbl.dueAt} is not null`),
    /** Home's newest tasks without a date. */
    index("tasks_open_no_date_idx")
      .on(tbl.workspaceId, tbl.createdAt.desc().nullsFirst(), sql`${tbl.id} collate "C" desc`)
      .where(
        sql`${tbl.deletedAt} is null and ${tbl.status} = 'open' and ${tbl.dueDate} is null and ${tbl.dueAt} is null`,
      ),
    /** Home's tasks completed today. */
    index("tasks_done_idx")
      .on(tbl.workspaceId, tbl.completedAt.desc().nullsFirst(), sql`${tbl.id} collate "C" desc`)
      .where(sql`${tbl.deletedAt} is null and ${tbl.status} = 'done'`),
    index("tasks_remind_idx")
      .on(tbl.workspaceId, tbl.remindOffset)
      .where(
        sql`${tbl.remindOffset} IS NOT NULL AND ${tbl.remindedAt} IS NULL AND ${tbl.status} = 'open' AND ${tbl.deletedAt} IS NULL`,
      ),
    index("tasks_unconfirmed_reminder_idx")
      .on(tbl.workspaceId, tbl.remindedAt)
      .where(
        sql`${tbl.remindedAt} is not null and ${tbl.reminderSeenAt} is null and ${tbl.status} = 'open' and ${tbl.deletedAt} is null`,
      ),
    index("tasks_deleted_at_idx").on(tbl.workspaceId, tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("tasks_delete_batch_idx")
      .on(tbl.workspaceId, tbl.deleteBatchId)
      .where(sql`${tbl.deleteBatchId} is not null`),
    /** Finds text anywhere in a title or notes; the expressions match the ones search uses. */
    index("tasks_search_idx")
      .using(
        "gin",
        tbl.workspaceId,
        sql`(coalesce(${tbl.title}, '')) gin_trgm_ops`,
        sql`(coalesce(${tbl.notes}, '')) gin_trgm_ops`,
      )
      .where(sql`${tbl.deletedAt} is null`),
  ],
);
