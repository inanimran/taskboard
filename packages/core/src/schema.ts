import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable as t,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** ISO-8601 UTC with milliseconds, e.g. 2026-10-16T09:30:00.000Z. The one timestamp format in the database. */
export const isoNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

/** Soft-delete columns shared by the trashable tables. Rows of one cascade share `deleteBatchId`. */
const softDelete = () => ({
  deletedAt: text("deleted_at"),
  deletedBy: text("deleted_by"),
  deleteBatchId: text("delete_batch_id"),
});

const createdAt = () => text("created_at").notNull().default(isoNow);
const updatedAt = () => text("updated_at").notNull().default(isoNow);
const json = <T = unknown>(name: string) => text(name, { mode: "json" }).$type<T>();

// ---------------------------------------------------------------------------
// boards, stages and labels
// ---------------------------------------------------------------------------

export const boards = t(
  "boards",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    /** Short uppercase identifier prefix (WEB); every task on the board reads `${key}-${number}`. */
    key: text("key").notNull(),
    /** The number the next new task on this board takes. Only ever increments: numbers are never reused. */
    nextTaskNumber: integer("next_task_number").notNull().default(1),
    /** Marks the board as starred; it does not change its place in the list. */
    starred: integer("starred", { mode: "boolean" }).notNull().default(false),
    /** Target of home quick-add and task creation without a board. Exactly one board is the default. */
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull().default(0),
    /** Hidden from active lists while kept readable; null when the board is active. */
    archivedAt: text("archived_at"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("boards_position_idx").on(tbl.position),
    /** Keys are stored uppercase; the case-insensitive index keeps two spellings apart at the DB level too. */
    uniqueIndex("boards_key_unique").on(sql`lower(${tbl.key})`),
    /** At most one live default board. */
    uniqueIndex("boards_live_default_unique")
      .on(tbl.isDefault)
      .where(sql`${tbl.isDefault} = 1 and ${tbl.deletedAt} is null`),
    index("boards_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("boards_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);

export const boardStages = t(
  "board_stages",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The column's accent colour; null renders in the default colour. */
    color: text("color"),
    position: integer("position").notNull().default(0),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("board_stages_board_idx").on(tbl.boardId, tbl.position),
    index("board_stages_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("board_stages_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);

export const labels = t(
  "labels",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("labels_board_idx").on(tbl.boardId, tbl.position),
    /** Label names are unique per board, ignoring case. */
    uniqueIndex("labels_board_name_unique").on(tbl.boardId, sql`lower(${tbl.name})`),
  ],
);

export const boardProperties = t(
  "board_properties",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** text | number | select | multi_select | date | checkbox | url; immutable after creation. */
    type: text("type").notNull(),
    /** Ordered choices for select and multi_select: [{ id, name, color }]. */
    options: json<{ id: string; name: string; color: string | null }[]>("options").notNull().default([]),
    position: integer("position").notNull().default(0),
    showInList: integer("show_in_list", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("board_properties_board_idx").on(tbl.boardId, tbl.position),
    /** Property names are unique per board, ignoring case. */
    uniqueIndex("board_properties_board_name_unique").on(tbl.boardId, sql`lower(${tbl.name})`),
  ],
);

export const taskPropertyValues = t(
  "task_property_values",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    propertyId: text("property_id")
      .notNull()
      .references(() => boardProperties.id, { onDelete: "cascade" }),
    /** JSON-encoded value matching the property type; a missing row means no value. */
    value: json<unknown>("value").notNull(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.taskId, tbl.propertyId] }),
    index("task_property_values_property_idx").on(tbl.propertyId),
  ],
);

// ---------------------------------------------------------------------------
// tasks
// ---------------------------------------------------------------------------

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
    /** A date-only value is an all-day due date; with `dueHasTime` it is an ISO instant. */
    dueAt: text("due_at"),
    dueHasTime: integer("due_has_time", { mode: "boolean" }).notNull().default(false),
    /** Minutes before the due instant (09:00 local for an all-day task) to remind; null = no reminder. */
    remindOffset: integer("remind_offset"),
    /** Stamp of the fired reminder, so a crash or rerun never fires one twice. */
    remindedAt: text("reminded_at"),
    /** When the owner confirmed the fired reminder; null while it is still unconfirmed on Home. */
    reminderSeenAt: text("reminder_seen_at"),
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
    parentTaskId: text("parent_task_id").references((): AnySQLiteColumn => tasks.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    completedAt: text("completed_at"),
    /** Actor label of the creator (username or token name). */
    createdBy: text("created_by"),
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
    /** Numbers are unique per board and never reused, so a soft-deleted task keeps its own. */
    uniqueIndex("tasks_board_number_unique").on(tbl.boardId, tbl.number),
    index("tasks_parent_idx").on(tbl.parentTaskId, tbl.position),
    index("tasks_due_idx").on(tbl.status, tbl.dueAt),
    /** Home groups and the calendar window range over a due date; the live-only index keeps them off a table scan. */
    index("tasks_due_live_idx").on(tbl.dueAt).where(sql`${tbl.deletedAt} is null`),
    index("tasks_status_completed_idx").on(tbl.status, tbl.completedAt),
    index("tasks_remind_idx")
      .on(tbl.remindOffset)
      .where(sql`${tbl.remindOffset} IS NOT NULL AND ${tbl.remindedAt} IS NULL`),
    index("tasks_unconfirmed_reminder_idx")
      .on(tbl.remindedAt)
      .where(sql`${tbl.remindedAt} is not null and ${tbl.reminderSeenAt} is null`),
    index("tasks_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("tasks_delete_batch_idx").on(tbl.deleteBatchId).where(sql`${tbl.deleteBatchId} is not null`),
  ],
);

export const taskLabels = t(
  "task_labels",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    labelId: text("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.taskId, tbl.labelId] }),
    index("task_labels_label_idx").on(tbl.labelId),
  ],
);

/** `task_id` waits for `depends_on_id`; both tasks are on the same board. */
export const taskDependencies = t(
  "task_dependencies",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    dependsOnId: text("depends_on_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.taskId, tbl.dependsOnId] }),
    index("task_dependencies_depends_on_idx").on(tbl.dependsOnId),
  ],
);

export const taskComments = t(
  "task_comments",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    /** Stored as written so a renamed or deleted account still names the author. */
    authorLabel: text("author_label"),
    /** True when this comment asks the owner a question that needs an answer. */
    needsAnswer: integer("needs_answer", { mode: "boolean" }).notNull().default(false),
    /** Up to 4 short answers the owner can pick with one tap, in order; null when none. */
    suggestedAnswers: json<string[]>("suggested_answers"),
    /** When an owner comment, completion, trash or deletion closed an open question. */
    answeredAt: text("answered_at"),
    /** When the owner dismissed the question; undo clears it. */
    dismissedAt: text("dismissed_at"),
    ...softDelete(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    index("task_comments_task_idx").on(tbl.taskId, tbl.createdAt),
    index("task_comments_open_question_idx")
      .on(tbl.taskId)
      .where(
        sql`${tbl.needsAnswer} = 1 and ${tbl.answeredAt} is null and ${tbl.dismissedAt} is null and ${tbl.deletedAt} is null`,
      ),
    index("task_comments_deleted_at_idx").on(tbl.deletedAt).where(sql`${tbl.deletedAt} is not null`),
    index("task_comments_delete_batch_idx")
      .on(tbl.deleteBatchId)
      .where(sql`${tbl.deleteBatchId} is not null`),
  ],
);

/**
 * A task mentioned as `@WEB-12` in a source task's notes (sourceCommentId null) or a comment.
 * Target and text are fixed when first written; the text stays linked when the target moves board.
 * Rows stay through trash/restore and cascade only when the source or target is purged for good.
 */
export const taskMentions = t(
  "task_mentions",
  {
    id: text("id").primaryKey(),
    sourceTaskId: text("source_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    sourceCommentId: text("source_comment_id").references(() => taskComments.id, { onDelete: "cascade" }),
    targetTaskId: text("target_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** The identifier as written, without the leading `@`. */
    text: text("text").notNull(),
    actor: text("actor"),
    createdAt: createdAt(),
  },
  (tbl) => [
    uniqueIndex("task_mentions_description_target_unique")
      .on(tbl.sourceTaskId, tbl.targetTaskId)
      .where(sql`${tbl.sourceCommentId} is null`),
    uniqueIndex("task_mentions_comment_target_unique")
      .on(tbl.sourceCommentId, tbl.targetTaskId)
      .where(sql`${tbl.sourceCommentId} is not null`),
    index("task_mentions_source_idx").on(tbl.sourceTaskId, tbl.sourceCommentId),
    index("task_mentions_target_idx").on(tbl.targetTaskId),
  ],
);

/** Progress of the one-time background index of existing notes and comments after upgrade. */
export const mentionIndexState = t("mention_index_state", {
  id: integer("id").primaryKey(),
  maxTaskRowid: integer("max_task_rowid"),
  maxCommentRowid: integer("max_comment_rowid"),
  taskCursor: text("task_cursor").notNull().default(""),
  commentCursor: text("comment_cursor").notNull().default(""),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
});

/** Append-only task and board log; owner notes saves merge while typing. purgeTrash removes rows of purged tasks/boards. */
export const taskActivity = t(
  "task_activity",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id"),
    boardId: text("board_id"),
    action: text("action").notNull(), // task.created, task.moved, comment.added, …
    actor: text("actor"),
    details: json<Record<string, unknown>>("details"),
    batchId: text("batch_id"),
    at: text("at").notNull().default(isoNow),
  },
  (tbl) => [
    index("task_activity_task_idx").on(tbl.taskId, tbl.at),
    index("task_activity_board_idx").on(tbl.boardId, tbl.at),
    index("task_activity_at_idx").on(tbl.at),
    index("task_activity_batch_idx").on(tbl.batchId),
    /** Feed and per-card agent flags scan only token (agent) events since the seen marker. */
    index("task_activity_agent_idx").on(tbl.at, tbl.taskId).where(sql`substr(${tbl.actor}, 1, 6) = 'token:'`),
    index("task_activity_action_task_idx").on(tbl.action, tbl.taskId),
  ],
);

/** Keys for idempotent REST creates; a row records the created record for one scope and key. `actor` holds that scope. */
export const idempotencyKeys = t(
  "idempotency_keys",
  {
    actor: text("actor").notNull(),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    rowId: text("row_id").notNull(),
    requestHash: text("request_hash").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [
    uniqueIndex("idempotency_keys_actor_key_unique").on(tbl.actor, tbl.key),
    index("idempotency_keys_created_at_idx").on(tbl.createdAt),
  ],
);

/** A bulk edit's inverse operations, so the toast's Undo can replay them. */
export const taskBatches = t("task_batches", {
  id: text("id").primaryKey(),
  actor: text("actor"),
  /** `{ taskId, field, from, to }[]`; the inverse is applied in reverse order. */
  ops: json<{ taskId: string; field: string; from: unknown; to: unknown }[]>("ops").notNull(),
  undoneAt: text("undone_at"),
  createdAt: createdAt(),
});

/**
 * Board keys a board has moved away from. A key is never given to a different board afterwards (a
 * rename back to its own old key still works), so an old `KEY-12` can never name a stranger's task.
 */
export const retiredBoardKeys = t(
  "retired_board_keys",
  {
    key: text("key").primaryKey(),
    /** No foreign key: the key stays retired even if the board is later purged for good. */
    boardId: text("board_id").notNull(),
    retiredAt: text("retired_at").notNull().default(isoNow),
  },
  (tbl) => [index("retired_board_keys_board_idx").on(tbl.boardId)],
);

/**
 * Identifiers a task has moved away from (board id and number), so old links and `@KEY-N` texts
 * still resolve to the same task after a board move. Numbers are never reused on a board.
 */
export const taskOldIdentifiers = t(
  "task_old_identifiers",
  {
    boardId: text("board_id").notNull(),
    number: integer("number").notNull(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    movedAt: text("moved_at").notNull().default(isoNow),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.boardId, tbl.number] }),
    index("task_old_identifiers_task_idx").on(tbl.taskId),
  ],
);

// ---------------------------------------------------------------------------
// settings and auth
// ---------------------------------------------------------------------------

/** App-level settings, e.g. timezone. `value` is JSON-encoded. */
export const settings = t("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: updatedAt(),
});

export const users = t(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [uniqueIndex("users_username_unique").on(sql`lower(${tbl.username})`)],
);

export const sessions = t(
  "sessions",
  {
    /** SHA-256 hex digest of the session token; the token itself is never stored. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: text("expires_at").notNull(),
    createdAt: createdAt(),
    lastSeenAt: text("last_seen_at"),
  },
  (tbl) => [index("sessions_user_idx").on(tbl.userId), index("sessions_expires_at_idx").on(tbl.expiresAt)],
);

export const apiTokens = t("api_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** SHA-256 hex digest of the token; the token itself is shown once and never stored. */
  tokenHash: text("token_hash").notNull().unique(),
  /** First 8 characters of the token, for display in the UI. */
  prefix: text("prefix").notNull(),
  lastUsedAt: text("last_used_at"),
  createdAt: createdAt(),
  revokedAt: text("revoked_at"),
});
