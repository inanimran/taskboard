import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { desc, eq, inArray, lte } from "drizzle-orm";
import {
  getAgentSeenCursor,
  markerFromAccountCreation,
  storeAgentSeenCursor,
  storedAgentSeenCursor,
} from "../agentSeen";
import { type Ctx, emitChange, snapshot, tx } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import { getSettings, type Settings } from "../settings";
import { enrichActivityDetails } from "./activity";
import {
  type AgentActivityRow,
  agentDisplayName,
  listUnseenAgentActivityWithLineage,
  openQuestionOnlyRoots,
} from "./agentActivity";
import { chunks, isDict } from "./util";

const CAP = 50;

export type AgentChangeTask = {
  id: string;
  identifier: string | null;
  title: string | null;
  boardId: string | null;
  boardName: string | null;
  status: "open" | "done" | null;
  stageId: string | null;
  deleted: boolean;
};

export type AgentEntityRef = { id: string; name: string };
export type AgentTaskRef = { id: string; identifier: string; title: string | null };
export type AgentSubtaskRef = { id: string; title: string | null };

/**
 * One net field change. Entity-valued fields use refs so names are already resolved:
 * stage/board are `{ id, name }`, labels are arrays of those, dependencies are task refs,
 * parent is a task ref or null, an attachment is `{ id, name }` or null, and a property uses `field: "property"` with `label` set to
 * the property name and readable `from`/`to` values.
 */
export type AgentFieldChange = {
  field: string;
  label: string;
  from: unknown;
  to: unknown;
  /** Present when the change belongs to a subtask rolled up into this task's entry. */
  subtask?: AgentSubtaskRef;
};

export type AgentChangeEntry = {
  task: AgentChangeTask;
  lastChangeAt: string;
  lastEventId: string | null;
  agents: string[];
  changes: {
    created: boolean;
    fields: AgentFieldChange[];
    notes: { from: string | null; to: string | null } | null;
    subtasks: { completed: string[]; reopened: string[] };
    comments: { count: number; lastAgentComment: string | null };
  };
};

export type AgentChangesResult = {
  entries: AgentChangeEntry[];
  /** True number of tasks with unseen changes; `entries` is capped at 50 newest first. */
  total: number;
  /** The newest unseen agent event, suitable for POST /agent-changes/seen { eventId }. */
  latestEventId: string | null;
  seenAt: string | null;
};

export type AgentSeenInput = { at?: string; seenAt?: string; eventId?: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const asVersion = (value: unknown) => (value === undefined ? null : value);

function stageRef(id: unknown, name: unknown): AgentEntityRef | null {
  if (typeof id !== "string" || !id) return null;
  return { id, name: typeof name === "string" ? name : id };
}

function labelRefs(raw: unknown, refs?: unknown): AgentEntityRef[] {
  if (Array.isArray(refs)) {
    return refs.filter(isDict).map((item) => ({
      id: String(item.id ?? ""),
      name: String(item.name ?? item.id ?? ""),
    }));
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is string => typeof id === "string").map((id) => ({ id, name: id }));
}

function taskRef(raw: unknown): AgentTaskRef | null {
  if (!isDict(raw) || typeof raw.id !== "string") return null;
  return {
    id: raw.id,
    identifier: typeof raw.identifier === "string" ? raw.identifier : raw.id,
    title: typeof raw.title === "string" ? raw.title : null,
  };
}

function taskRefs(raw: unknown, refs?: unknown): AgentTaskRef[] {
  if (Array.isArray(refs)) {
    return refs.filter(isDict).map((item) => ({
      id: String(item.id ?? ""),
      identifier: String(item.identifier ?? item.id ?? ""),
      title: typeof item.title === "string" ? item.title : null,
    }));
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((id): id is string => typeof id === "string")
    .map((id) => ({
      id,
      identifier: id,
      title: null,
    }));
}

function boardRef(raw: unknown): AgentEntityRef | null {
  if (isDict(raw) && typeof raw.id === "string") {
    return { id: raw.id, name: typeof raw.name === "string" ? raw.name : raw.id };
  }
  if (typeof raw === "string" && raw) return { id: raw, name: raw };
  return null;
}

function userRef(raw: unknown): AgentEntityRef | null {
  if (isDict(raw) && typeof raw.id === "string") {
    return { id: raw.id, name: typeof raw.username === "string" ? raw.username : raw.id };
  }
  if (typeof raw === "string" && raw) return { id: raw, name: raw };
  return null;
}

function commentBodyFromEvent(details: Record<string, unknown>, bodies: Map<string, string>): string | null {
  const commentId = typeof details.commentId === "string" ? details.commentId : null;
  if (commentId && bodies.has(commentId)) return bodies.get(commentId) ?? null;
  if (typeof details.body === "string") return details.body;
  const changes = details.changes;
  if (isDict(changes) && isDict(changes.body) && typeof changes.body.to === "string") {
    return changes.body.to;
  }
  return null;
}

/** Feed of unseen agent changes across boards, one net entry per top-level task, newest first. */
export async function getAgentChanges(ctx: Ctx): Promise<AgentChangesResult> {
  return await snapshot(ctx, readAgentChanges);
}

async function readAgentChanges(ctx: Ctx): Promise<AgentChangesResult> {
  const { rows, lineage } = await listUnseenAgentActivityWithLineage(ctx);
  const questionOnlyRoots = await openQuestionOnlyRoots(ctx, rows, lineage);
  const marker = await getAgentSeenCursor(ctx);
  if (!rows.length) {
    return { entries: [], total: 0, latestEventId: null, seenAt: marker?.at ?? null };
  }

  const rootOf = (taskId: string): string => {
    const chain = lineage.get(taskId) ?? [taskId];
    return chain.at(-1) ?? taskId;
  };

  const eventsByRoot = new Map<string, AgentActivityRow[]>();
  for (const row of rows) {
    const root = rootOf(row.taskId);
    const list = eventsByRoot.get(root);
    if (list) list.push(row);
    else eventsByRoot.set(root, [row]);
  }

  const taskIds = new Set<string>();
  for (const root of eventsByRoot.keys()) taskIds.add(root);
  for (const row of rows) {
    taskIds.add(row.taskId);
    for (const id of lineage.get(row.taskId) ?? []) taskIds.add(id);
  }
  const taskRows = new Map<string, typeof schema.tasks.$inferSelect>();
  for (const chunk of chunks([...taskIds])) {
    for (const row of await ctx.ws.select().from(schema.tasks).where(inArray(schema.tasks.id, chunk))) {
      taskRows.set(row.id, row);
    }
  }

  const boardIds = new Set<string>();
  for (const row of taskRows.values()) boardIds.add(row.boardId);
  for (const row of rows) if (row.boardId) boardIds.add(row.boardId);
  const boardRows = new Map<string, typeof schema.boards.$inferSelect>();
  for (const chunk of chunks([...boardIds])) {
    for (const board of await ctx.ws.select().from(schema.boards).where(inArray(schema.boards.id, chunk))) {
      boardRows.set(board.id, board);
    }
  }

  const commentIds = new Set<string>();
  for (const row of rows) {
    if (row.action.startsWith("task_comment.") && isDict(row.details)) {
      const id = row.details.commentId;
      if (typeof id === "string") commentIds.add(id);
    }
  }
  const commentBodies = new Map<string, string>();
  for (const chunk of chunks([...commentIds])) {
    for (const comment of await ctx.ws
      .select({ id: schema.taskComments.id, body: schema.taskComments.body })
      .from(schema.taskComments)
      .where(inArray(schema.taskComments.id, chunk))) {
      commentBodies.set(comment.id, comment.body);
    }
  }

  type NetField = {
    field: string;
    label: string;
    from: unknown;
    to: unknown;
    subtask?: AgentSubtaskRef;
  };

  const entries: AgentChangeEntry[] = [];
  for (const [root, rawEvents] of eventsByRoot) {
    const rootRow = taskRows.get(root);
    const titleOf = (id: string): string | null => taskRows.get(id)?.title ?? null;
    const agentNames = new Set<string>();
    const fields = new Map<string, NetField>();
    const subtasks = new Map<string, { from: string; to: string; title: string | null }>();
    const comments = { count: 0, lastAgentComment: null as string | null };
    let created = false;
    const notes: { value: { from: unknown; to: unknown } | null } = { value: null };
    let lastChangeAt = rawEvents[0]?.at ?? "";
    let lastEventId: string | null = null;
    let lastRowId = -1;

    const applyField = (
      key: string,
      field: string,
      label: string,
      from: unknown,
      to: unknown,
      subtask?: AgentSubtaskRef,
    ) => {
      const fromValue = asVersion(from);
      const toValue = asVersion(to);
      const existing = fields.get(key);
      if (existing) {
        existing.to = toValue;
        if (subtask) existing.subtask = subtask;
      } else {
        fields.set(key, { field, label, from: fromValue, to: toValue, ...(subtask ? { subtask } : {}) });
      }
    };
    const applyNotes = (from: unknown, to: unknown, scope?: AgentSubtaskRef) => {
      const fromValue = (from as string | null) ?? null;
      const toValue = (to as string | null) ?? null;
      if (scope) {
        applyField(`notes:${scope.id}`, "notes", "Notes", fromValue, toValue, scope);
      } else if (notes.value) {
        notes.value.to = toValue;
      } else {
        notes.value = { from: fromValue, to: toValue };
      }
    };
    const applyLabels = (from: AgentEntityRef[], to: AgentEntityRef[], scope?: AgentSubtaskRef) => {
      applyField(scope ? `labels:${scope.id}` : "labels", "labels", "Labels", from, to, scope);
    };
    const applySubtaskStatus = (id: string, to: "open" | "done") => {
      const existing = subtasks.get(id);
      if (existing) existing.to = to;
      else subtasks.set(id, { from: to === "done" ? "open" : "done", to, title: titleOf(id) });
    };

    const events = rawEvents;
    const createdIndex = events.findIndex(
      (event) =>
        event.taskId === root && (event.action === "task.created" || event.action === "task.spawned"),
    );

    for (const [index, event] of events.entries()) {
      const details = (await enrichActivityDetails(ctx, event.action, event.details)) ?? {};
      const name = agentDisplayName(event.actor);
      if (name) agentNames.add(name);
      if (event.at > lastChangeAt) lastChangeAt = event.at;
      if (event.rowId >= lastRowId) {
        lastRowId = event.rowId;
        lastEventId = event.id;
      }
      const isDescendant = event.taskId !== root;
      const scope: AgentSubtaskRef | undefined = isDescendant
        ? { id: event.taskId, title: titleOf(event.taskId) }
        : undefined;
      const key = (field: string) => (scope ? `${field}:${scope.id}` : field);

      if (event.action.startsWith("task_comment.")) {
        if (event.action === "task_comment.created") comments.count += 1;
        if (event.action === "task_comment.created" || event.action === "task_comment.updated") {
          const body = commentBodyFromEvent(details, commentBodies);
          if (body !== null) comments.lastAgentComment = body;
        }
        continue;
      }

      if (isDescendant) {
        if (event.action === "task.completed") {
          applySubtaskStatus(event.taskId, "done");
          continue;
        }
        if (event.action === "task.reopened") {
          applySubtaskStatus(event.taskId, "open");
          continue;
        }
        if (event.action === "task.created" || event.action === "task.spawned") continue;
      }

      if (!isDescendant && createdIndex !== -1 && index < createdIndex) {
        // Initial labels/properties are logged just before task.created in the same transaction.
        if (event.action === "task.labels_set" || event.action === "task.properties_set") continue;
      }

      if (event.action === "task.created" || event.action === "task.spawned") {
        if (!isDescendant) created = true;
        continue;
      }
      if (event.action === "task.deleted" || event.action === "task.restored") continue;

      if (event.action === "task.completed") {
        applyField(key("status"), "status", "Status", "open", "done", scope);
        continue;
      }
      if (event.action === "task.reopened") {
        applyField(key("status"), "status", "Status", "done", "open", scope);
        continue;
      }
      if (event.action === "task.labels_set") {
        applyLabels(
          labelRefs(details.from, details.fromLabels),
          labelRefs(details.to, details.toLabels),
          scope,
        );
        continue;
      }
      if (event.action === "task.properties_set") {
        const props = isDict(details.properties) ? details.properties : {};
        for (const [propName, value] of Object.entries(props)) {
          applyField(key(`property:${propName}`), "property", propName, null, value, scope);
        }
        continue;
      }
      if (event.action === "task.depends_on_set") {
        applyField(
          key("dependencies"),
          "dependencies",
          "Depends on",
          taskRefs(details.from, details.fromTasks),
          taskRefs(details.to, details.toTasks),
          scope,
        );
        continue;
      }
      if (event.action.startsWith("task.attachment_")) {
        const file = { id: String(details.attachmentId ?? ""), name: String(details.name ?? "") };
        const isGone = event.action === "task.attachment_removed";
        // One change for each file, so that one that was added and removed again is none.
        const [from, to] = isGone ? [file, null] : [null, file];
        applyField(key(`attachment:${file.id}`), "attachment", "Attachment", from, to, scope);
        continue;
      }
      if (event.action !== "task.updated" && event.action !== "task.moved") continue;

      if (Array.isArray(details.droppedLabelIds) && details.droppedLabelIds.length) {
        const dropped = labelRefs(details.droppedLabelIds, details.droppedLabels);
        applyLabels(dropped, [], scope);
      }

      const changes = isDict(details.changes) ? details.changes : {};
      for (const [fieldKey, rawChange] of Object.entries(changes)) {
        if (!isDict(rawChange)) continue;
        if (fieldKey === "properties") {
          for (const [propName, propChange] of Object.entries(rawChange)) {
            if (!isDict(propChange)) continue;
            applyField(
              key(`property:${propName}`),
              "property",
              propName,
              propChange.from,
              propChange.to,
              scope,
            );
          }
          continue;
        }
        const from = rawChange.from;
        const to = rawChange.to;
        switch (fieldKey) {
          case "title":
            applyField(key("title"), "title", "Title", from, to, scope);
            break;
          case "notes":
            applyNotes(from, to, scope);
            break;
          case "priority":
            applyField(key("priority"), "priority", "Priority", from, to, scope);
            break;
          case "dueAt":
            applyField(key("dueAt"), "dueAt", "Due", from, to, scope);
            break;
          case "recurrence":
            applyField(key("recurrence"), "recurrence", "Repeat", from, to, scope);
            break;
          case "remindOffset":
            applyField(key("remindOffset"), "remindOffset", "Reminder", from, to, scope);
            break;
          case "status":
            applyField(key("status"), "status", "Status", from, to, scope);
            break;
          case "stageId":
            applyField(
              key("stage"),
              "stage",
              "Stage",
              stageRef(from, rawChange.fromName),
              stageRef(to, rawChange.toName),
              scope,
            );
            break;
          case "boardId":
            applyField(
              key("board"),
              "board",
              "Board",
              boardRef(rawChange.fromBoard ?? from),
              boardRef(rawChange.toBoard ?? to),
              scope,
            );
            break;
          case "parentTaskId":
            applyField(
              key("parent"),
              "parent",
              "Parent task",
              taskRef(rawChange.fromTask ?? from),
              taskRef(rawChange.toTask ?? to),
              scope,
            );
            break;
          case "labels":
            applyLabels(labelRefs(from, rawChange.fromLabels), labelRefs(to, rawChange.toLabels), scope);
            break;
          case "assigneeId":
            applyField(
              key("assignee"),
              "assignee",
              "Assignee",
              userRef(rawChange.fromUser ?? from),
              userRef(rawChange.toUser ?? to),
              scope,
            );
            break;
          default:
            break;
        }
      }
    }

    const netFields = [...fields.values()]
      .filter((field) => !same(field.from, field.to))
      .map((field) => ({
        ...field,
        from: asVersion(field.from),
        to: asVersion(field.to),
        ...(field.subtask ? { subtask: field.subtask } : {}),
      }));
    const completed: string[] = [];
    const reopened: string[] = [];
    for (const item of subtasks.values()) {
      if (item.from === item.to) continue;
      const title = item.title ?? "Untitled task";
      if (item.to === "done") completed.push(title);
      else reopened.push(title);
    }
    const notesChange =
      notes.value && !same(notes.value.from, notes.value.to)
        ? {
            from: (notes.value.from as string | null) ?? null,
            to: (notes.value.to as string | null) ?? null,
          }
        : null;

    const rootEvents = events.filter((event) => event.taskId === root);
    const fallbackBoardId =
      rootRow?.boardId ??
      rootEvents.find((event) => event.boardId)?.boardId ??
      events.find((event) => event.boardId)?.boardId ??
      null;
    const board = rootRow
      ? boardRows.get(rootRow.boardId)
      : fallbackBoardId
        ? boardRows.get(fallbackBoardId)
        : undefined;
    const fallbackTitle = (() => {
      for (const event of [...rootEvents].reverse()) {
        const details = event.details;
        if (
          (event.action === "task.created" || event.action === "task.spawned") &&
          isDict(details) &&
          typeof details.title === "string"
        ) {
          return details.title;
        }
      }
      return null;
    })();
    const task: AgentChangeTask = rootRow
      ? {
          id: rootRow.id,
          identifier: taskIdentifierOf(board?.key ?? "TSK", rootRow.number),
          title: rootRow.title,
          boardId: rootRow.boardId,
          boardName: board?.name ?? null,
          status: rootRow.status === "done" ? "done" : "open",
          stageId: rootRow.stageId,
          deleted: Boolean(rootRow.deletedAt),
        }
      : {
          id: root,
          identifier: null,
          title: fallbackTitle,
          boardId: fallbackBoardId,
          boardName: board?.name ?? null,
          status: null,
          stageId: null,
          deleted: true,
        };

    const hasChanges =
      created ||
      netFields.length > 0 ||
      notesChange !== null ||
      completed.length > 0 ||
      reopened.length > 0 ||
      comments.count > 0 ||
      comments.lastAgentComment !== null ||
      task.deleted;
    if (!hasChanges) continue;
    if (questionOnlyRoots.has(root)) continue;

    entries.push({
      task,
      lastChangeAt,
      lastEventId,
      agents: [...agentNames].sort(),
      changes: {
        created,
        fields: netFields,
        notes: notesChange,
        subtasks: { completed, reopened },
        comments,
      },
    });
  }

  entries.sort((a, b) => {
    const byTime = b.lastChangeAt.localeCompare(a.lastChangeAt);
    if (byTime !== 0) return byTime;
    return (b.lastEventId ?? "").localeCompare(a.lastEventId ?? "");
  });
  return {
    entries: entries.slice(0, CAP),
    total: entries.length,
    latestEventId: rows.at(-1)?.id ?? null,
    seenAt: marker?.at ?? null,
  };
}

/**
 * Advances the owner's seen marker to the supplied time or activity event id. The marker is
 * monotonic, and using the snapshot's event id keeps changes logged after the client fetched the
 * feed unseen. Emits a setting change event so other open pages refresh.
 */
export async function markAgentChangesSeen(ctx: Ctx, input: AgentSeenInput): Promise<Settings> {
  return await tx(ctx, async (ctx) => {
    if (!ctx.userId) {
      throw new ServiceError("forbidden", "An account is needed to mark changes seen");
    }
    const userId = ctx.userId;
    const timeInput = input.at ?? input.seenAt;
    const A = schema.taskActivity;
    let candidate: { at: string; seq: number };
    if (input.eventId) {
      const [row] = await ctx.ws
        .select({ at: A.at, seq: A.seq, id: A.id })
        .from(A)
        .where(eq(A.id, input.eventId))
        .limit(1);
      if (!row) throw new ServiceError("invalid", "eventId: unknown activity event");
      // The client names the last event it was shown; never advance past it. A lower seq that
      // becomes visible only after this mark is an accepted small race.
      candidate = { at: row.at, seq: Number(row.seq) };
    } else if (timeInput) {
      const parsed = Date.parse(timeInput);
      if (Number.isNaN(parsed) || new Date(parsed).getUTCFullYear() < 1) {
        throw new ServiceError("invalid", "at: enter a valid ISO date-time");
      }
      // Never trust a client clock ahead of the server: a future marker would hide later changes.
      const at = new Date(Math.min(parsed, ctx.now().getTime())).toISOString();
      const [latest] = await ctx.ws
        .select({ seq: A.seq })
        .from(A)
        .where(lte(A.at, at))
        .orderBy(desc(A.seq))
        .limit(1);
      candidate = { at, seq: Number(latest?.seq ?? 0) };
    } else {
      throw new ServiceError("invalid", "Pass at (ISO time) or eventId");
    }

    // Lock the membership that holds the marker, so two marks cannot move it back.
    const [member] = await ctx.ws
      .select({ userId: schema.workspaceMembers.userId })
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, userId))
      .for("no key update");
    if (!member) throw new ServiceError("forbidden", "An account is needed to mark changes seen");
    const stored = await storedAgentSeenCursor(ctx, userId);
    if (stored) {
      if (candidate.seq <= stored.seq) return await getSettings(ctx);
    } else {
      const creation = await markerFromAccountCreation(ctx, userId);
      if (candidate.seq < creation.seq) return await getSettings(ctx);
    }

    await storeAgentSeenCursor(ctx, candidate);
    emitChange(ctx, {
      entity: "setting",
      id: "agentSeenAt",
      boardId: null,
      action: "updated",
      audience: { userIds: [userId], sessionsOnly: true },
    });
    return await getSettings(ctx);
  });
}
