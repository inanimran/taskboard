import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { TASK_TITLE_MAX } from "../constants";
import type { Ctx } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import { parseRecurrence, reminderInstant } from "../recurrence";
import { isDateOnly } from "../time";
import { loadAgentChangedTaskIds } from "./agentActivity";
import { loadTaskFiles, type TaskAttachment, type TaskFile, type TaskFiles } from "./files";
import { memberRole } from "./memberRole";
import { loadTaskMentions, type TaskMentionRef } from "./mentions";
import { namesOf } from "./names";
import { openQuestionTaskIds } from "./questions";
import { withBoardKeys } from "./taskIdentifiers";
import { chunks } from "./util";

export const POSITION_STEP = 1000;
export const MAX_DUPLICATE_SUBTREE = 1000;

/** API/DTO due fields from the two stored columns. */
export function dueFieldsOf(row: { dueDate: string | null; dueAt: string | null }): {
  dueAt: string | null;
  dueHasTime: boolean;
} {
  if (row.dueAt !== null && row.dueAt !== undefined) return { dueAt: row.dueAt, dueHasTime: true };
  return { dueAt: row.dueDate ?? null, dueHasTime: false };
}

/** Stored due columns from the API/DTO due fields. */
export function dueColumns(
  dueAt: string | null,
  dueHasTime: boolean,
): { dueDate: string | null; dueAt: string | null } {
  if (dueAt === null) return { dueDate: null, dueAt: null };
  if (!isDateOnly(dueAt)) {
    if (!dueHasTime) throw new Error("dueColumns: timed due value requires dueHasTime");
    return { dueDate: null, dueAt };
  }
  return { dueDate: dueAt, dueAt: null };
}

/** The next manual position for a live board (after every existing one). */
export async function nextBoardPosition(ctx: Ctx): Promise<number> {
  const [row] = await ctx.ws
    .select({ position: sql<number>`coalesce(max(${schema.boards.position}), 0)` })
    .from(schema.boards)
    .where(isNull(schema.boards.deletedAt))
    .limit(1);
  return Number(row?.position ?? 0) + POSITION_STEP;
}

export type TaskRow = typeof schema.tasks.$inferSelect;
export type TaskPriority = (typeof schema.TASK_PRIORITIES)[number];
export type TaskStatus = (typeof schema.TASK_STATUSES)[number];
export type TaskProgress = { done: number; total: number };
export type BatchOp = { taskId: string; field: string; from: unknown; to: unknown };
export type TaskLabelRef = { id: string; name: string; color: string | null };
export type TaskAssigneeRef = {
  id: string;
  username: string;
  /** Cannot be given tasks: turned off, or no longer in the workspace. */
  disabled: boolean;
  /** Only when they left the workspace or were removed from it. */
  removed?: true;
};
export type TaskDependencyRef = {
  id: string;
  identifier: string;
  title: string | null;
  status: TaskStatus;
  stageId: string | null;
};
/** Board card DTO: the task without its notes body, with a flag so the UI can show an indicator. */
export type TaskCard = Omit<Task, "notes"> & { hasNotes: boolean };

export type ReminderEvent = { type: "reminder"; task: Task };

export type Task = {
  id: string;
  title: string | null;
  notes: string | null;
  number: number;
  boardId: string;
  identifier: string;
  stageId: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: string | null;
  dueHasTime: boolean;
  remindOffset: number | null;
  remindAt: string | null;
  remindedAt: string | null;
  reminderSeenAt: string | null;
  recurrence: string | null;
  recurrenceDay: number | null;
  recurrenceClock: string | null;
  parentTaskId: string | null;
  position: number;
  completedAt: string | null;
  assigneeId: string | null;
  assignee: TaskAssigneeRef | null;
  assignedAt: string | null;
  assignedBy: string | null;
  assignmentSeenAt: string | null;
  createdBy: string | null;
  createdByUserId: string | null;
  nextTaskId: string | null;
  labels: TaskLabelRef[];
  /** Tasks this one waits for; open ones first, trashed targets left out. */
  dependsOn: TaskDependencyRef[];
  /** Tasks waiting for this one; open ones first, trashed dependents left out. */
  requiredBy: TaskDependencyRef[];
  /** Tasks mentioned as `@WEB-12` in the notes; target fixed when first written. */
  mentions?: TaskMentionRef[];
  /** Files attached to the task, oldest first. */
  attachments?: TaskAttachment[];
  /** Files the notes link to. */
  files?: TaskFile[];
  /** Number of entries in dependsOn that are open (not done). */
  openDependencies: number;
  /** Values keyed by property id; definitions are on the board. */
  properties?: Record<string, unknown>;
  /** True while the task has unseen visible agent changes; always sent by the server. */
  agentChanged?: boolean;
  /** True while at least one open question comment waits on this task. */
  needsYou?: boolean;
  progress: TaskProgress;
  createdAt: string;
  updatedAt: string;
};

export const EMPTY_PROGRESS: TaskProgress = { done: 0, total: 0 };

export function validateTitle(title: string | null | undefined): string | null {
  const text = title?.trim() || null;
  if (text && text.length > TASK_TITLE_MAX) {
    throw new ServiceError("invalid", `Title: at most ${TASK_TITLE_MAX} characters`);
  }
  return text;
}

export const normalizeNotes = (notes: string | null | undefined): string | null => notes?.trim() || null;

/** Assignment metadata for a new assignee; self-assignment by a person is already seen. */
export function assignmentColumnsFor(
  ctx: Ctx,
  nextAssigneeId: string | null,
  nowIso: string,
): { assignedAt: string | null; assignedBy: string | null; assignmentSeenAt: string | null } {
  if (!nextAssigneeId) return { assignedAt: null, assignedBy: null, assignmentSeenAt: null };
  const selfAssign = !ctx.actor.startsWith("token:") && ctx.userId === nextAssigneeId;
  return {
    assignedAt: nowIso,
    assignedBy: ctx.actor,
    assignmentSeenAt: selfAssign ? nowIso : null,
  };
}

/**
 * The enabled accounts of the workspace among these ids, with their usernames. Call it after the board and task locks: it
 * locks the accounts in id order, so none is turned off or removed before the tasks given to them are
 * written.
 */
export async function activeUsers(
  ctx: Ctx,
  ids: string[],
): Promise<Map<string, { id: string; username: string }>> {
  const out = new Map<string, { id: string; username: string }>();
  for (const chunk of chunks([...new Set(ids)].sort())) {
    if (!chunk.length) continue;
    const rows = await ctx.ws
      .select({ id: schema.users.id, username: schema.users.username })
      .from(schema.workspaceMembers)
      .innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
      .where(and(inArray(schema.users.id, chunk), isNull(schema.users.disabledAt)))
      .orderBy(sql`${schema.users.id} collate "C" asc`)
      .for("share", { of: schema.users });
    // Read again under the lock: the first answer may still hold somebody removed while it waited.
    const members = await memberRole(ctx, chunk);
    for (const row of rows) if (members.has(row.id)) out.set(row.id, row);
  }
  return out;
}

/** The enabled accounts of the workspace among these ids. */
export async function activeUserIds(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  return new Set((await activeUsers(ctx, ids)).keys());
}

export function validatePriority(priority: string | undefined | null): TaskPriority {
  if (priority === undefined) return "none";
  const found = (["none", "low", "normal", "high"] as const).find((p) => p === priority);
  if (!found) throw new ServiceError("invalid", "priority: choose none, low, normal or high");
  return found;
}

export function validateRecurrence(
  recurrence: string | null | undefined,
  dueAt: string | null,
): string | null {
  const rule = parseRecurrence(recurrence);
  if (rule && !dueAt) {
    throw new ServiceError(
      "invalid",
      "A recurring task needs a due date: set dueAt, or clear the recurrence",
    );
  }
  return rule || null;
}

/** Field-level changes between two rows; `updatedAt` is bookkeeping, not a change. */
export function diff(before: object, after: object): Record<string, { from: unknown; to: unknown }> {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(a)) {
    if (key === "updatedAt") continue;
    const from = b[key] ?? null;
    const to = a[key] ?? null;
    if (!Object.is(from, to)) out[key] = { from, to };
  }
  return out;
}

export type TaskReadContext = {
  boardKeys: Map<string, string>;
  assignees: Map<string, TaskAssigneeRef>;
  labels: Map<string, TaskLabelRef[]>;
  dependsOn: Map<string, TaskDependencyRef[]>;
  requiredBy: Map<string, TaskDependencyRef[]>;
  mentions: Map<string, TaskMentionRef[]>;
  files: Map<string, TaskFiles>;
  properties: Map<string, Record<string, unknown>>;
  progress: Map<string, TaskProgress>;
  agentChanged: Set<string>;
  needsYou: Set<string>;
};

/** Assignees by id. Somebody who is no longer in the workspace shows like a turned-off account. */
async function loadAssignees(ctx: Ctx, userIds: string[]): Promise<Map<string, TaskAssigneeRef>> {
  const out = new Map<string, TaskAssigneeRef>();
  for (const { id, username, disabled, role } of (await namesOf(ctx, userIds)).values()) {
    out.set(id, { id, username, disabled, ...(role === null ? { removed: true } : {}) });
  }
  return out;
}

async function loadLabels(ctx: Ctx, taskIds: string[]): Promise<Map<string, TaskLabelRef[]>> {
  const out = new Map<string, TaskLabelRef[]>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    if (!chunk.length) continue;
    const rows = await ctx.ws
      .select({
        taskId: schema.taskLabels.taskId,
        id: schema.labels.id,
        name: schema.labels.name,
        color: schema.labels.color,
      })
      .from(schema.taskLabels)
      .innerJoin(schema.labels, eq(schema.labels.id, schema.taskLabels.labelId))
      .where(inArray(schema.taskLabels.taskId, chunk))
      .orderBy(
        asc(schema.labels.position),
        sql`${schema.labels.name} collate "C" asc`,
        sql`${schema.labels.id} collate "C" asc`,
      );
    for (const row of rows) {
      const list = out.get(row.taskId);
      const label = { id: row.id, name: row.name, color: row.color };
      if (list) list.push(label);
      else out.set(row.taskId, [label]);
    }
  }
  return out;
}

type DependencyJoinRow = {
  ownerId: string;
  id: string;
  number: number;
  title: string | null;
  status: string;
  stageId: string | null;
  key: string;
};

function dependencyRefs(rows: DependencyJoinRow[]): Map<string, TaskDependencyRef[]> {
  const out = new Map<string, TaskDependencyRef[]>();
  const sorted = [...rows].sort(
    (a, b) =>
      (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) ||
      a.number - b.number ||
      a.id.localeCompare(b.id),
  );
  for (const row of sorted) {
    const ref: TaskDependencyRef = {
      id: row.id,
      identifier: taskIdentifierOf(row.key, row.number),
      title: row.title,
      status: row.status === "done" ? "done" : "open",
      stageId: row.stageId,
    };
    const list = out.get(row.ownerId);
    if (list) list.push(ref);
    else out.set(row.ownerId, [ref]);
  }
  return out;
}

async function loadTaskDependencies(
  ctx: Ctx,
  taskIds: string[],
): Promise<{ dependsOn: Map<string, TaskDependencyRef[]>; requiredBy: Map<string, TaskDependencyRef[]> }> {
  const D = schema.taskDependencies;
  const { id, number, title, status, stageId, boardId, deletedAt } = schema.tasks;
  /** The tasks at one end of the dependencies whose other end is in `owners`. */
  const load = async (
    owner: typeof D.taskId | typeof D.dependsOnId,
    other: typeof owner,
    owners: string[],
  ) => {
    const rows = await ctx.ws
      .select({ ownerId: owner, id, number, title, status, stageId, boardId })
      .from(D)
      .innerJoin(schema.tasks, eq(id, other))
      .where(and(inArray(owner, owners), isNull(deletedAt)));
    return dependencyRefs(await withBoardKeys(ctx, rows));
  };
  const dependsOn = new Map<string, TaskDependencyRef[]>();
  const requiredBy = new Map<string, TaskDependencyRef[]>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    if (!chunk.length) continue;
    for (const [task, list] of await load(D.taskId, D.dependsOnId, chunk)) dependsOn.set(task, list);
    for (const [task, list] of await load(D.dependsOnId, D.taskId, chunk)) requiredBy.set(task, list);
  }
  return { dependsOn, requiredBy };
}

export async function descendantProgress(ctx: Ctx, rootIds: string[]): Promise<Map<string, TaskProgress>> {
  const out = new Map<string, TaskProgress>();
  for (const chunk of chunks([...new Set(rootIds)])) {
    if (!chunk.length) continue;
    const result = await ctx.ws.execute<{ root: string; total: number; done: number }>(
      (workspaceId) => sql`
      with recursive d(root, id, done) as (
        select parent_task_id::text, id::text, case when status = 'done' then 1 else 0 end
        from tasks
        where workspace_id = ${workspaceId} and parent_task_id in (${sql.join(
          chunk.map((id) => sql`${id}`),
          sql`, `,
        )})
          and deleted_at is null
        union
        select d.root, t.id, case when t.status = 'done' then 1 else 0 end
        from tasks t join d on t.parent_task_id = d.id
        where t.workspace_id = ${workspaceId} and t.deleted_at is null
      )
      select root, count(*) as total, coalesce(sum(done), 0) as done from d group by root
    `,
    );
    for (const row of result.rows) {
      out.set(row.root, { done: Number(row.done), total: Number(row.total) });
    }
  }
  return out;
}

async function loadTaskProperties(
  ctx: Ctx,
  taskIds: string[],
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    if (!chunk.length) continue;
    // One query for every value on these tasks, not one query per card.
    const rows = await ctx.ws
      .select({
        taskId: schema.taskPropertyValues.taskId,
        propertyId: schema.taskPropertyValues.propertyId,
        value: schema.taskPropertyValues.value,
      })
      .from(schema.taskPropertyValues)
      .where(inArray(schema.taskPropertyValues.taskId, chunk));
    for (const row of rows) {
      let map = out.get(row.taskId);
      if (!map) {
        map = {};
        out.set(row.taskId, map);
      }
      map[row.propertyId] = row.value;
    }
  }
  return out;
}

export async function loadReadContext(
  ctx: Ctx,
  rows: Pick<TaskRow, "id" | "boardId" | "assigneeId">[],
): Promise<TaskReadContext> {
  const boardIds = [...new Set(rows.map((r) => r.boardId))];
  const boardKeys = new Map<string, string>();
  for (const chunk of chunks(boardIds)) {
    if (!chunk.length) continue;
    const found = await ctx.ws
      .select({ id: schema.boards.id, key: schema.boards.key })
      .from(schema.boards)
      .where(inArray(schema.boards.id, chunk));
    for (const board of found) boardKeys.set(board.id, board.key);
  }
  const assigneeIds = rows
    .map((row) => row.assigneeId)
    .filter((id): id is string => id !== null && id !== undefined);
  const assignees = assigneeIds.length
    ? await loadAssignees(ctx, assigneeIds)
    : new Map<string, TaskAssigneeRef>();
  const ids = rows.map((r) => r.id);
  const dependencies = await loadTaskDependencies(ctx, ids);
  const labels = await loadLabels(ctx, ids);
  const mentions = await loadTaskMentions(ctx, ids);
  const files = await loadTaskFiles(ctx, ids);
  const properties = await loadTaskProperties(ctx, ids);
  const progress = await descendantProgress(ctx, ids);
  const agentChanged = rows.length ? await loadAgentChangedTaskIds(ctx) : new Set<string>();
  const needsYou = rows.length ? await openQuestionTaskIds(ctx, ids) : new Set<string>();
  return {
    boardKeys,
    assignees,
    labels,
    dependsOn: dependencies.dependsOn,
    requiredBy: dependencies.requiredBy,
    mentions,
    files,
    properties,
    progress,
    agentChanged,
    needsYou,
  };
}

export function toTask(ctx: Ctx, row: TaskRow, rc: TaskReadContext): Task {
  const key = rc.boardKeys.get(row.boardId);
  if (!key) throw new ServiceError("not_found", "Board not found");
  const status = row.status === "done" ? "done" : "open";
  const priority = (["none", "low", "normal", "high"] as const).find((p) => p === row.priority) ?? "none";
  const due = dueFieldsOf(row);
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    number: row.number,
    boardId: row.boardId,
    identifier: taskIdentifierOf(key, row.number),
    stageId: row.stageId,
    status,
    priority,
    dueAt: due.dueAt,
    dueHasTime: due.dueHasTime,
    remindOffset: row.remindOffset,
    remindAt: reminderInstant(due.dueAt, row.remindOffset, ctx.workspace.timezone)?.toISOString() ?? null,
    remindedAt: row.remindedAt,
    reminderSeenAt: row.reminderSeenAt,
    recurrence: row.recurrence,
    recurrenceDay: row.recurrenceDay,
    recurrenceClock: row.recurrenceClock,
    parentTaskId: row.parentTaskId,
    position: row.position,
    completedAt: row.completedAt,
    assigneeId: row.assigneeId,
    assignee: row.assigneeId ? (rc.assignees.get(row.assigneeId) ?? null) : null,
    assignedAt: row.assignedAt,
    assignedBy: row.assignedBy,
    assignmentSeenAt: row.assignmentSeenAt,
    createdBy: row.createdBy,
    createdByUserId: row.createdByUserId,
    nextTaskId: row.nextTaskId,
    labels: rc.labels.get(row.id) ?? [],
    dependsOn: rc.dependsOn.get(row.id) ?? [],
    requiredBy: rc.requiredBy.get(row.id) ?? [],
    mentions: rc.mentions.get(row.id) ?? [],
    attachments: rc.files.get(row.id)?.attachments ?? [],
    files: rc.files.get(row.id)?.files ?? [],
    openDependencies: (rc.dependsOn.get(row.id) ?? []).filter((dep) => dep.status === "open").length,
    properties: rc.properties.get(row.id) ?? {},
    agentChanged: rc.agentChanged.has(row.id),
    needsYou: rc.needsYou.has(row.id),
    progress: rc.progress.get(row.id) ?? { ...EMPTY_PROGRESS },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toTaskCard(ctx: Ctx, row: TaskRow, rc: TaskReadContext): TaskCard {
  const { notes, ...rest } = toTask(ctx, row, rc);
  return { ...rest, hasNotes: Boolean(notes?.trim()) };
}

export async function taskDto(ctx: Ctx, row: TaskRow): Promise<Task> {
  return toTask(ctx, row, await loadReadContext(ctx, [row]));
}

export async function tasksDto(ctx: Ctx, rows: TaskRow[]): Promise<Task[]> {
  const rc = await loadReadContext(ctx, rows);
  return rows.map((row) => toTask(ctx, row, rc));
}
