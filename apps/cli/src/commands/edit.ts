import type { Task, TaskPatch } from "@taskboard/client";
import {
  type CliOptions,
  commonFlags,
  commonOptions,
  dueNeedsTimezone,
  dueValue,
  flagList,
  flagString,
  parseCli,
  parseDueInput,
  parseNotesInput,
  parsePropFlags,
  printHelp,
  resolveNotes,
} from "../args";
import { createContext, getTimezone } from "../context";
import { UsageError } from "../errors";
import { writeJson } from "../format";
import { buildPropertyMap } from "../properties";
import { createResolver, pickLabel, resolveAssignee } from "../resolve";

export const help = `Usage: taskboard edit KEY-N [options]

Edit a task's fields.

Options:
  --title TEXT           New title
  --priority LEVEL       low, normal, high or none
  --assignee NAME        Person by username, @username, id, me (the token's owner), none or unassigned
  --due DATE             today, tomorrow, fri, Dec 28, YYYY-MM-DD or YYYY-MM-DDTHH:mm (optional time), or none
  --label NAME           Add a label; repeat for several
  --unlabel NAME         Remove a label; repeat for several
  --notes TEXT           Replace notes (markdown); @WEB-12 links another task
  --notes-file PATH      Read notes from a file
  --notes -              Read notes from stdin
  --depends-on KEY-N     Add a dependency (the task waits for KEY-N); repeat for several
  --no-depends-on KEY-N  Remove a dependency; repeat for several
  --prop NAME=VALUE      Set a custom property; repeat for several properties (empty clears)
  --json                 Output raw JSON
  --url <url>            Server URL
  --token <token>        API token
  -h, --help             Show help`;

const editOptions = {
  ...commonOptions,
  title: { type: "string" },
  priority: { type: "string" },
  assignee: { type: "string" },
  due: { type: "string" },
  label: { type: "string", multiple: true },
  unlabel: { type: "string", multiple: true },
  notes: { type: "string" },
  "notes-file": { type: "string" },
  prop: { type: "string", multiple: true },
  "depends-on": { type: "string", multiple: true },
  "no-depends-on": { type: "string", multiple: true },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, editOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const key = positionals[0];
  if (!key) throw new UsageError("edit requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("edit takes one task identifier");
  const title = flagString(values, "title");
  const priority = flagString(values, "priority");
  const assignee = flagString(values, "assignee");
  if (
    priority !== undefined &&
    priority !== "low" &&
    priority !== "normal" &&
    priority !== "high" &&
    priority !== "none"
  ) {
    throw new UsageError(`Invalid --priority "${priority}": choose low, normal, high or none`);
  }
  const dueRaw = flagString(values, "due");
  const due = dueRaw !== undefined ? parseDueInput(dueRaw, { allowNone: true }) : undefined;
  const notesInput = parseNotesInput(values);
  const propFlags = parsePropFlags(values);
  const labels = flagList(values, "label").map((label) => label.trim());
  const unlabels = flagList(values, "unlabel").map((label) => label.trim());
  if (labels.some((label) => label.length === 0)) {
    throw new UsageError("--label requires a non-empty label name");
  }
  if (unlabels.some((label) => label.length === 0)) {
    throw new UsageError("--unlabel requires a non-empty label name");
  }
  const dependsOn = flagList(values, "depends-on").map((ref) => ref.trim());
  const removeDependsOn = flagList(values, "no-depends-on").map((ref) => ref.trim());
  if (dependsOn.some((ref) => !ref)) {
    throw new UsageError("--depends-on requires a task identifier (KEY-N)");
  }
  if (removeDependsOn.some((ref) => !ref)) {
    throw new UsageError("--no-depends-on requires a task identifier (KEY-N)");
  }
  if (
    title === undefined &&
    priority === undefined &&
    assignee === undefined &&
    due === undefined &&
    notesInput === undefined &&
    propFlags.length === 0 &&
    labels.length === 0 &&
    unlabels.length === 0 &&
    dependsOn.length === 0 &&
    removeDependsOn.length === 0
  ) {
    throw new UsageError(
      "Nothing to edit: pass --title, --priority, --assignee, --due, --notes, --prop, --label, --unlabel, --depends-on or --no-depends-on",
    );
  }
  const ctx = await createContext(flags);
  const patch: TaskPatch = {};
  if (title !== undefined) patch.title = title;
  if (priority !== undefined) patch.priority = priority;
  if (assignee !== undefined) {
    const resolved = await resolveAssignee(createResolver(ctx.client), assignee, {
      allowNone: true,
      allowUnassigned: true,
    });
    patch.assigneeId = resolved === "unassigned" ? null : resolved;
  }
  if (due !== undefined) {
    const tz = dueNeedsTimezone(due) ? await getTimezone(ctx.client) : "";
    patch.dueAt = dueValue(due, tz, ctx.now);
  }
  if (notesInput !== undefined) patch.notes = (await resolveNotes(notesInput)) ?? null;
  let current: Task | undefined;
  if (propFlags.length > 0 || labels.length > 0 || unlabels.length > 0) {
    current = await ctx.client.tasks.get(key);
  }
  if (propFlags.length && current) {
    patch.properties = buildPropertyMap(propFlags, await ctx.client.properties.list(current.boardId));
  }
  let addLabelIds: string[] = [];
  let removeLabelIds: string[] = [];
  if (current && (labels.length > 0 || unlabels.length > 0)) {
    const boardLabels = await createResolver(ctx.client).labels(current.boardId);
    addLabelIds = [...new Set(labels.map((ref) => pickLabel(boardLabels, ref).id))];
    removeLabelIds = [...new Set(unlabels.map((ref) => pickLabel(boardLabels, ref).id))];
  }
  if (dependsOn.length) patch.addDependsOn = dependsOn;
  if (removeDependsOn.length) patch.removeDependsOn = removeDependsOn;
  let task = Object.keys(patch).length > 0 ? await ctx.client.tasks.update(key, patch) : current;
  if (current && (addLabelIds.length > 0 || removeLabelIds.length > 0)) {
    await ctx.client.tasks.bulk({
      ids: [current.id],
      ...(addLabelIds.length ? { addLabelIds } : {}),
      ...(removeLabelIds.length ? { removeLabelIds } : {}),
    });
    task = await ctx.client.tasks.get(key);
  }
  if (!task) task = await ctx.client.tasks.get(key);
  if (ctx.json) {
    writeJson(task);
    return;
  }
  process.stdout.write(`Updated ${task.identifier}\n`);
}
