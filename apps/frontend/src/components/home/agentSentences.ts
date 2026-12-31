import type { AgentChangeEntry, AgentFieldChange } from "@taskboard/client";
import type { TimeFormat } from "../../lib/date";
import { type Change, describeChange, type HistoryNames, joinFiles, type Phrase } from "../task-pane/history";

/** The feed's field names, as the History sentences call them. */
const KEYS: Record<string, string> = {
  dueAt: "due",
  recurrence: "repeat",
  remindOffset: "reminder",
  dependencies: "dependsOn",
};

const toChange = ({ field, label, from, to }: AgentFieldChange): Change => ({
  key: field === "property" ? `property:${label}` : (KEYS[field] ?? field),
  from,
  to,
});

/** The feed sends names with its values, so nothing needs looking up. */
const namesFor = (tz: string, timeFormat: TimeFormat): HistoryNames => {
  const none = () => undefined;
  return { stage: none, board: none, label: none, task: none, user: none, tz, timeFormat };
};

/**
 * What agents did to one task, as parts that follow their name: "changed Effort from 5 to 8",
 * "completed Prototype", "edited the description". The same words as the History in the task pane.
 */
export function describeEntry(
  { task, changes }: AgentChangeEntry,
  tz: string,
  timeFormat: TimeFormat = "auto",
): Phrase[] {
  const names = namesFor(tz, timeFormat);
  const parts: Phrase[] = [];
  if (task.deleted) parts.push(["moved this to the trash"]);
  if (changes.created) {
    parts.push(task.boardName ? ["added this task to ", { strong: task.boardName }] : ["added this task"]);
  }
  const isFile = ({ field, subtask }: AgentFieldChange) => field === "attachment" && !subtask;
  for (const field of changes.fields.filter((field) => !isFile(field))) {
    const [change = toChange(field)] = joinFiles([toChange(field)]);
    const phrase = describeChange(change, names);
    parts.push(field.subtask ? [...phrase, " in ", { strong: field.subtask.title ?? "a subtask" }] : phrase);
  }
  for (const change of joinFiles(changes.fields.filter(isFile).map(toChange))) {
    parts.push(describeChange(change, names));
  }
  for (const title of changes.subtasks.completed) parts.push(["completed ", { strong: title }]);
  for (const title of changes.subtasks.reopened) parts.push(["reopened ", { strong: title }]);
  if (changes.notes) {
    parts.push(describeChange({ key: "notes", from: changes.notes.from, to: changes.notes.to }, names));
  }
  const { count } = changes.comments;
  if (count > 0) parts.push([count === 1 ? "commented" : `commented ${count} times`]);
  return parts;
}

/** "Claude", "Claude and Codex". */
export function agentNames(agents: string[]): string {
  if (agents.length < 2) return agents[0] ?? "An agent";
  return `${agents.slice(0, -1).join(", ")} and ${agents.at(-1)}`;
}
