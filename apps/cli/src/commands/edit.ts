import type { TaskPatch } from "@taskboard/client";
import {
  type CliOptions,
  commonFlags,
  commonOptions,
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

export const help = `Usage: taskboard edit KEY-N [options]

Edit a task's fields.

Options:
  --title TEXT           New title
  --priority LEVEL       low, normal, high or none
  --due DATE             YYYY-MM-DD, YYYY-MM-DDTHH:mm, today, tomorrow or none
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
  due: { type: "string" },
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
    due === undefined &&
    notesInput === undefined &&
    propFlags.length === 0 &&
    dependsOn.length === 0 &&
    removeDependsOn.length === 0
  ) {
    throw new UsageError(
      "Nothing to edit: pass --title, --priority, --due, --notes, --prop, --depends-on or --no-depends-on",
    );
  }
  const ctx = await createContext(flags);
  const patch: TaskPatch = {};
  if (title !== undefined) patch.title = title;
  if (priority !== undefined) patch.priority = priority;
  if (due !== undefined) {
    const tz = due.kind === "word" ? await getTimezone(ctx.client) : "";
    patch.dueAt = dueValue(due, tz, ctx.now);
  }
  if (notesInput !== undefined) patch.notes = (await resolveNotes(notesInput)) ?? null;
  if (propFlags.length) {
    const current = await ctx.client.tasks.get(key);
    patch.properties = buildPropertyMap(propFlags, await ctx.client.properties.list(current.boardId));
  }
  if (dependsOn.length) patch.addDependsOn = dependsOn;
  if (removeDependsOn.length) patch.removeDependsOn = removeDependsOn;
  const task = await ctx.client.tasks.update(key, patch);
  if (ctx.json) {
    writeJson(task);
    return;
  }
  process.stdout.write(`Updated ${task.identifier}\n`);
}
