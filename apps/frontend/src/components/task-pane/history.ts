import type { TaskActivityEntry, TaskComment } from "@taskboard/client";
import { addDays, dayKey, formatDueTime, splitDue, type TimeFormat } from "../../lib/date";
import { formatReminderOffset } from "../../lib/reminder";

/** One changed thing, with the value before and after. `key` is what later changes to it fold into. */
export type Change = { key: string; from: unknown; to: unknown; count?: number };

/** A run of changes by one actor, read as one sentence. */
export type ChangeGroup = {
  kind: "changes";
  id: string;
  actor: string | null;
  userId: string | null;
  at: string;
  changes: Change[];
};

export type MentionHistoryItem = {
  kind: "mention";
  id: string;
  at: string;
  actor: string | null;
  userId: string | null;
  sourceTaskId: string;
  sourceKind: "description" | "comment";
  commentId: string | null;
  identifier: string;
  title: string | null;
  sourceTaskDeleted: boolean;
  sourceDeleted: boolean;
  /** Mentions folded into this line; the fields above describe the newest one. */
  group: { description: boolean; comments: number };
};

export type HistoryItem =
  ChangeGroup | MentionHistoryItem | { kind: "comment"; id: string; at: string; comment: TaskComment };

/** Part of a sentence; `strong` parts are what the eye should find. */
export type Phrase = Array<string | { strong: string }>;

/** Looks up names the activity log only has ids for. Undefined when the thing is gone or not loaded. */
export type HistoryNames = {
  stage: (id: string) => string | undefined;
  board: (id: string) => string | undefined;
  label: (id: string) => string | undefined;
  task: (id: string) => string | undefined;
  user: (id: string) => string | undefined;
  tz: string;
  timeFormat?: TimeFormat;
};

const GROUP_GAP_MS = 5 * 60_000;
const VALUE_MAX = 60;

/** Task columns worth a mention. The rest of a change (position, derived times) goes with one of these. */
const FIELD_KEYS: Record<string, string> = {
  title: "title",
  notes: "notes",
  priority: "priority",
  dueAt: "due",
  remindOffset: "reminder",
  recurrence: "repeat",
  stageId: "stage",
  boardId: "board",
  parentTaskId: "parent",
  labels: "labels",
  assigneeId: "assignee",
};

type FromTo = { from?: unknown; to?: unknown };

/**
 * The value before (`side` "from") or after. The server adds names for ids beside them, as they were at
 * the time: a `fromName`, or whole objects such as `fromLabels`. Older entries only have the ids.
 */
function sideValue(change: Record<string, unknown>, side: "from" | "to"): unknown {
  const id = change[side] ?? null;
  const name = change[`${side}Name`];
  if (typeof id === "string" && typeof name === "string") return { id, name };
  const user = change[`${side}User`];
  if (user && typeof user === "object") {
    const ref = user as { id?: unknown; username?: unknown; name?: unknown };
    const username = typeof ref.username === "string" ? ref.username : ref.name;
    return { id: ref.id, name: username };
  }
  for (const kind of ["Labels", "Tasks", "Task", "Board"]) {
    if (change[side + kind]) return change[side + kind];
  }
  return id;
}

const fromTo = (key: string, change: object): Change => {
  const values = change as Record<string, unknown>;
  return { key, from: sideValue(values, "from"), to: sideValue(values, "to") };
};

function entryChanges({ action, details }: TaskActivityEntry): Change[] {
  const d = (details ?? {}) as Record<string, unknown> & FromTo;
  switch (action) {
    case "task.created":
      return [{ key: "created", from: null, to: "created" }];
    case "task.spawned":
      return [{ key: "created", from: null, to: "spawned" }];
    case "task.completed":
      return [{ key: "status", from: "open", to: "done" }];
    case "task.reopened":
      return [{ key: "status", from: "done", to: "open" }];
    case "task.deleted":
      return [{ key: "trash", from: false, to: true }];
    case "task.restored":
      return [{ key: "trash", from: true, to: false }];
    case "task_comment.deleted":
      return [{ key: `comment:${String(d.commentId)}`, from: true, to: false }];
    case "task_comment.restored":
      return [{ key: `comment:${String(d.commentId)}`, from: false, to: true }];
    case "task.attachment_added":
    case "task.attachment_removed":
    case "task.attachment_restored": {
      const file = { id: String(d.attachmentId), name: String(d.name ?? "") };
      const key = `attachment:${file.id}`;
      if (action === "task.attachment_removed") return [{ key, from: file, to: null }];
      return [{ key, from: null, to: { ...file, isBack: action === "task.attachment_restored" } }];
    }
    case "task.labels_set":
      return [fromTo("labels", d)];
    case "task.depends_on_set":
      return [fromTo("dependsOn", d)];
    case "task.properties_set":
      return Object.entries((d.properties ?? {}) as Record<string, unknown>).map(([name, to]) => ({
        key: `property:${name}`,
        from: null,
        to,
      }));
    case "task.moved":
    case "task.updated": {
      const changes = (d.changes ?? {}) as Record<string, FromTo | undefined>;
      const out: Change[] = [];
      for (const [column, change] of Object.entries(changes)) {
        const key = FIELD_KEYS[column];
        // Another board has its own stages, so the board says it all.
        if (!change || !key || (key === "stage" && changes.boardId)) continue;
        out.push(fromTo(key, change));
      }
      const properties = (changes.properties ?? {}) as Record<string, FromTo | undefined>;
      for (const [name, change] of Object.entries(properties)) {
        if (change) out.push({ key: `property:${name}`, from: change.from ?? null, to: change.to ?? null });
      }
      return out;
    }
    default:
      // Reorders, reminders, comments (shown themselves) and anything this version doesn't know.
      return [];
  }
}

/** A value without its names, which may be missing on one side. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  return value && typeof value === "object" ? (value as { id?: unknown }).id : (value ?? null);
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/** Several changes to one thing become one, from the first value to the last. */
function fold(changes: Change[]): Change[] {
  const byKey = new Map<string, Change>();
  for (const change of changes) {
    if (change.key === "created") {
      // The labels and properties a task starts with are logged just before it.
      for (const key of [...byKey.keys()]) {
        if (key === "labels" || key.startsWith("property:")) byKey.delete(key);
      }
    }
    const earlier = byKey.get(change.key);
    byKey.set(change.key, earlier ? { ...change, from: earlier.from } : change);
  }
  const folded = [...byKey.values()].filter((change) => !sameValue(change.from, change.to));
  const comments = new Map<string, Change>();
  const out: Change[] = [];
  for (const change of folded) {
    if (!change.key.startsWith("comment:")) {
      out.push(change);
      continue;
    }
    const kind = change.to ? "restored" : "deleted";
    const grouped = comments.get(kind);
    if (grouped) {
      grouped.count = (grouped.count ?? 1) + 1;
    } else {
      const combined = { ...change, key: `comment:${kind}`, count: 1 };
      comments.set(kind, combined);
      out.push(combined);
    }
  }
  return out;
}

function parseMentionEntry(entry: TaskActivityEntry): MentionHistoryItem | null {
  if (entry.action !== "task.mentioned") return null;
  const d = (entry.details ?? {}) as Record<string, unknown>;
  const sourceTask =
    d.sourceTask && typeof d.sourceTask === "object"
      ? (d.sourceTask as {
          id?: string;
          identifier?: string;
          title?: string | null;
          deleted?: boolean;
        })
      : null;
  const identifier =
    (typeof sourceTask?.identifier === "string" && sourceTask.identifier) ||
    (typeof d.sourceIdentifier === "string" && d.sourceIdentifier) ||
    (typeof d.text === "string" && d.text) ||
    "";
  if (!identifier) return null;
  const title =
    (typeof sourceTask?.title === "string" ? sourceTask.title : null) ??
    (typeof d.sourceTitle === "string" ? d.sourceTitle : null);
  const sourceKind = d.sourceKind === "comment" ? "comment" : "description";
  const commentId = typeof d.commentId === "string" ? d.commentId : null;
  // Deleted comments no longer arrive from the server; an old entry still should not show a line.
  if (sourceKind === "comment" && d.sourceDeleted === true) return null;
  const sourceTaskDeleted = !sourceTask || sourceTask.deleted === true;
  const sourceDeleted = d.sourceDeleted === true || sourceTaskDeleted;
  return {
    kind: "mention",
    id: entry.id,
    at: entry.at,
    actor: entry.actor,
    userId: entry.userId,
    sourceTaskId: typeof d.sourceTaskId === "string" ? d.sourceTaskId : (sourceTask?.id ?? ""),
    sourceKind,
    commentId,
    identifier,
    title,
    sourceTaskDeleted,
    sourceDeleted,
    group: { description: sourceKind === "description", comments: sourceKind === "comment" ? 1 : 0 },
  };
}

/**
 * Comments and changes in one list, oldest first. `entries` come newest first, as the server sends them;
 * with `hasEarlier` they are only the latest ones, and comments from before them are left out as well.
 */
export function buildHistory(
  entries: readonly TaskActivityEntry[],
  comments: readonly TaskComment[],
  hasEarlier = false,
): HistoryItem[] {
  const since = hasEarlier ? (entries.at(-1)?.at ?? "") : "";
  type Source = { at: string; entry?: TaskActivityEntry; comment?: TaskComment };
  const sources: Source[] = [
    ...[...entries].reverse().map((entry) => ({ at: entry.at, entry })),
    ...comments.filter((c) => c.createdAt >= since).map((comment) => ({ at: comment.createdAt, comment })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  const items: HistoryItem[] = [];
  let group: ChangeGroup | null = null;
  for (const { at, entry, comment } of sources) {
    if (comment) {
      items.push({ kind: "comment", id: comment.id, at, comment });
      group = null;
      continue;
    }
    if (entry?.action === "task.mentioned") {
      const mention = parseMentionEntry(entry);
      if (mention) {
        items.push(mention);
        group = null;
      }
      continue;
    }
    const changes = entry ? entryChanges(entry) : [];
    if (!entry || changes.length === 0) continue;
    if (
      group &&
      group.actor === entry.actor &&
      group.userId === entry.userId &&
      Date.parse(at) - Date.parse(group.at) <= GROUP_GAP_MS
    ) {
      group.changes.push(...changes);
      group.at = at;
    } else {
      group = {
        kind: "changes",
        id: entry.id,
        actor: entry.actor,
        userId: entry.userId,
        at,
        changes: [...changes],
      };
      items.push(group);
    }
  }
  const folded = items.flatMap((item): HistoryItem[] => {
    if (item.kind !== "changes") return [item];
    const changes = fold(item.changes);
    return changes.length > 0 ? [{ ...item, changes }] : [];
  });
  const out: HistoryItem[] = [];
  for (const item of folded) {
    if (item.kind !== "mention") {
      out.push(item);
      continue;
    }
    const previous = out.at(-1);
    if (
      previous?.kind === "mention" &&
      previous.actor === item.actor &&
      previous.userId === item.userId &&
      previous.sourceTaskId === item.sourceTaskId
    ) {
      out[out.length - 1] = {
        ...item,
        group: {
          description: previous.group.description || item.sourceKind === "description",
          comments: previous.group.comments + (item.sourceKind === "comment" ? 1 : 0),
        },
      };
    } else {
      out.push(item);
    }
  }
  return out;
}

/** How a mention line continues before the source task's identifier and title. */
export function mentionPreposition(item: MentionHistoryItem): string {
  const { description, comments } = item.group;
  if (description && comments > 0) {
    return `in the description and ${comments === 1 ? "a comment" : `${comments} comments`} of `;
  }
  if (description) return "in the description of ";
  if (comments === 1) return "in a comment on ";
  return `in ${comments} comments on `;
}

export type EventComment = { id: string; body: string; question: boolean };

/**
 * One feed entry as a sentence and the comments it wrote. `events` come newest first. Unlike in the task
 * pane, which shows the comments themselves, writing one is part of the sentence.
 */
export function summarizeEvents(events: readonly TaskActivityEntry[]): {
  changes: Change[];
  comments: EventComment[];
} {
  const changes: Change[] = [];
  const comments = new Map<string, EventComment>();
  let edited = 0;
  for (const event of [...events].reverse()) {
    const d = (event.details ?? {}) as Record<string, unknown>;
    const id = String(d.commentId);
    if (event.action === "task_comment.created") {
      comments.set(id, { id, body: String(d.body ?? ""), question: d.needsAnswer === true });
    } else if (event.action === "task_comment.updated") {
      const body = (d.changes as { body?: FromTo } | undefined)?.body?.to;
      if (typeof body !== "string") continue;
      if (!comments.has(id)) edited += 1;
      comments.set(id, { id, question: false, ...comments.get(id), body });
    } else if (event.action === "task_comment.deleted" && comments.delete(id)) {
      // Written and deleted in one go: nothing is left to tell.
    } else {
      changes.push(...entryChanges(event));
    }
  }
  const written = [...comments.values()];
  const questions = written.filter((comment) => comment.question).length;
  const plainComments = written.length - questions - edited;
  const said = [
    plainComments > 0 && (plainComments === 1 ? "commented" : `commented ${plainComments} times`),
    edited > 0 && (edited === 1 ? "edited a comment" : `edited ${edited} comments`),
    questions > 0 && (questions === 1 ? "asked a question" : `asked ${questions} questions`),
  ].filter((text) => text !== false);
  const net = [...fold(changes), ...said.map((text) => ({ key: `said:${text}`, from: null, to: text }))];
  if (net.length === 0) net.push({ key: "said:nothing", from: null, to: "changed this and changed it back" });
  return { changes: net, comments: written };
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > VALUE_MAX ? `${line.slice(0, VALUE_MAX - 1).trimEnd()}…` : line;
}

// Making a formatter is slow, and a history asks for one or two dates per entry.
const monthDay = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric" });
const monthDayYear = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** A fixed date: "Today" would be wrong tomorrow. */
function dateText(value: string, tz: string, timeFormat: TimeFormat = "auto"): string {
  const date = splitDue(value, tz)?.date;
  if (!date) return value;
  const sameYear = date.slice(0, 4) === String(new Date().getFullYear());
  const day = (sameYear ? monthDay : monthDayYear).format(new Date(`${date}T12:00:00Z`));
  const time = formatDueTime(value, tz, timeFormat);
  return time ? `${day}, ${time}` : day;
}

function valueText(key: string, value: unknown, tz: string, timeFormat: TimeFormat = "auto"): string {
  if (Array.isArray(value))
    return shorten(value.map((item) => valueText(key, item, tz, timeFormat)).join(", "));
  const text = String(value);
  if (key === "priority") return text.charAt(0).toUpperCase() + text.slice(1);
  if (key === "reminder") {
    const minutes = Number(text);
    return Number.isFinite(minutes) ? formatReminderOffset(minutes) : `${text} min before`;
  }
  if (key === "due" || /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(text)) return dateText(text, tz, timeFormat);
  return shorten(text.replace(/^https?:\/\//, ""));
}

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** An id, or what the server already resolved it to. */
function nameOf(value: unknown, lookup: (id: string) => string | undefined): string | undefined {
  if (typeof value === "string") return lookup(value);
  if (!value || typeof value !== "object") return undefined;
  const { id, identifier, name, title } = value as Record<string, unknown>;
  // Somebody who left the workspace has only an id there, which says nothing to anybody.
  const known = [identifier, name, title].find((text) => typeof text === "string" && text && text !== id);
  return (known as string | undefined) ?? (typeof id === "string" ? lookup(id) : undefined);
}

function listDifference(change: Change): { added: unknown[]; removed: unknown[] } {
  const from = Array.isArray(change.from) ? change.from : [];
  const to = Array.isArray(change.to) ? change.to : [];
  const before = new Set(from.map(plain));
  const after = new Set(to.map(plain));
  return {
    added: to.filter((item) => !before.has(plain(item))),
    removed: from.filter((item) => !after.has(plain(item))),
  };
}

/** "the label design", "the labels design and bug", or "2 labels" when a name is missing. */
function namedList(
  items: unknown[],
  noun: string,
  plural: string,
  lookup: (id: string) => string | undefined,
) {
  const names = items.map((item) => nameOf(item, lookup));
  if (names.some((name) => !name)) return items.length === 1 ? [`a ${noun}`] : [`${items.length} ${plural}`];
  const phrase: Phrase = [items.length === 1 ? `the ${noun} ` : `the ${plural} `];
  names.forEach((name, index) => {
    if (index > 0) phrase.push(index === names.length - 1 ? " and " : ", ");
    phrase.push({ strong: name ?? "" });
  });
  return phrase;
}

function valueChange(label: string, change: Change, tz: string, timeFormat: TimeFormat = "auto"): Phrase {
  if (isEmpty(change.to)) return ["cleared ", { strong: label }];
  const to = { strong: valueText(change.key, change.to, tz, timeFormat) };
  if (isEmpty(change.from)) return ["set ", { strong: label }, " to ", to];
  return [
    "changed ",
    { strong: label },
    ` from ${valueText(change.key, change.from, tz, timeFormat)} to `,
    to,
  ];
}

/** Files that were attached together make one change, as do those removed or put back; the first says where. */
export function joinFiles(changes: readonly Change[]): Change[] {
  const joined: Change[] = [];
  const lists = new Map<string, Change[]>();
  for (const change of changes) {
    if (!change.key.startsWith("attachment")) {
      joined.push(change);
      continue;
    }
    const verb = verbOf(change);
    const list = lists.get(verb);
    if (list) list.push(change);
    else {
      const files = [change];
      lists.set(verb, files);
      joined.push({ key: `files:${verb}`, from: null, to: files });
    }
  }
  return joined;
}

const verbOf = ({ to }: Change) =>
  !to ? "removed" : (to as { isBack?: boolean }).isBack ? "restored" : "attached";

/** What happened, in words that follow the actor's name: "changed Effort from 5 to 8". */
export function describeChange(change: Change, names: HistoryNames): Phrase {
  const { key, from, to } = change;
  switch (key) {
    case "created":
      return [to === "spawned" ? "created this as the next repeat" : "created this"];
    case "status":
      return [to === "done" ? "completed this" : "reopened this"];
    case "trash":
      return [to ? "moved this to the trash" : "restored this"];
    case "title":
      return isEmpty(to) ? ["cleared the title"] : ["renamed this to ", { strong: shorten(String(to)) }];
    case "notes":
      return [
        isEmpty(from)
          ? "wrote the description"
          : isEmpty(to)
            ? "cleared the description"
            : "edited the description",
      ];
    case "priority":
      return valueChange(
        "Priority",
        { key, from: from === "none" ? null : from, to: to === "none" ? null : to },
        names.tz,
        names.timeFormat,
      );
    case "due":
      return valueChange("Due", change, names.tz, names.timeFormat);
    case "reminder":
      return valueChange("Reminder", change, names.tz, names.timeFormat);
    case "repeat":
      return valueChange("Repeat", change, names.tz, names.timeFormat);
    case "stage": {
      const target = nameOf(to, names.stage);
      const source = nameOf(from, names.stage);
      if (!target) return [isEmpty(to) ? "took this out of its stage" : "moved this to another stage"];
      return ["moved this ", ...(source ? [`from ${source} `] : []), "to ", { strong: target }];
    }
    case "board": {
      const target = nameOf(to, names.board);
      return target ? ["moved this to the board ", { strong: target }] : ["moved this to another board"];
    }
    case "parent": {
      if (isEmpty(to)) return ["made this a task of its own"];
      const parent = nameOf(to, names.task);
      return parent ? ["made this a subtask of ", { strong: parent }] : ["made this a subtask"];
    }
    case "assignee": {
      const target = nameOf(to, names.user);
      const source = nameOf(from, names.user);
      if (isEmpty(to)) return source ? ["unassigned ", { strong: source }] : ["unassigned this"];
      if (isEmpty(from)) return target ? ["assigned this to ", { strong: target }] : ["assigned this"];
      if (!source) return target ? ["assigned this to ", { strong: target }] : ["assigned this"];
      if (!target) return [`reassigned this from ${source}`];
      return [`reassigned this from ${source} to `, { strong: target }];
    }
    case "labels":
    case "dependsOn": {
      const { added, removed } = listDifference(change);
      const list = (items: unknown[]) =>
        key === "labels"
          ? namedList(items, "label", "labels", names.label)
          : namedList(items, "dependency on", "dependencies on", names.task).map((part) =>
              part === "a dependency on" ? "a dependency" : part,
            );
      return [
        ...(added.length ? ["added ", ...list(added)] : []),
        ...(added.length && removed.length ? [" and "] : []),
        ...(removed.length ? ["removed ", ...list(removed)] : []),
      ];
    }
    default: {
      if (key.startsWith("said:")) return [String(to)];
      if (key.startsWith("files:")) {
        const files = to as Change[];
        return files.flatMap(({ from, to }, index): Phrase => {
          const { name } = (to ?? from) as { name?: string };
          const before =
            index === 0 ? `${key.slice("files:".length)} ` : index === files.length - 1 ? " and " : ", ";
          return [before, { strong: shorten(name || "a file") }];
        });
      }
      if (key.startsWith("comment:")) {
        const count = change.count ?? 1;
        if (count > 1) return [to ? `restored ${count} comments` : `deleted ${count} comments`];
        return [to ? "restored a comment" : "deleted a comment"];
      }
      const name = key.slice(key.indexOf(":") + 1);
      if (typeof to === "boolean") return [to ? "ticked " : "unticked ", { strong: name }];
      return valueChange(name, change, names.tz, names.timeFormat);
    }
  }
}

export type NotesRestoreAction = "hidden" | "write" | "ask";

/**
 * What restoring a description to its older text would do, given the text now. Null is an empty
 * description; anything else than a string or null is an unknown old text.
 */
export function notesRestoreAction(from: unknown, to: unknown, current: string | null): NotesRestoreAction {
  if (from !== null && typeof from !== "string") return "hidden";
  const old = from ?? "";
  const now = current ?? "";
  if (now === old) return "hidden";
  const next = typeof to === "string" ? to : "";
  return now === next ? "write" : "ask";
}

let lastToday = { now: 0, tz: "", day: "" };
/** The same for every entry of a list, which asks once per entry. */
function todayOf(now: Date, tz: string): string {
  if (lastToday.now !== now.getTime() || lastToday.tz !== tz) {
    lastToday = { now: now.getTime(), tz, day: dayKey(now, tz) };
  }
  return lastToday.day;
}

/** "8:06 AM" today, "Yesterday", then "Dec 19". */
export function historyTime(
  iso: string,
  tz: string,
  now = new Date(),
  timeFormat: TimeFormat = "auto",
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const [day, today] = [dayKey(date, tz), todayOf(now, tz)];
  if (day === today) return formatDueTime(iso, tz, timeFormat) ?? "";
  if (day === addDays(today, -1)) return "Yesterday";
  return dateText(day, tz, timeFormat);
}
