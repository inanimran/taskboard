import type { NewTask } from "@taskboard/client";
import {
  type CliOptions,
  commonFlags,
  commonOptions,
  dueNeedsTimezone,
  dueValue,
  flagList,
  flagString,
  type PropFlag,
  parseCli,
  parseDueInput,
  parseNotesInput,
  parsePropFlags,
  printHelp,
  resolveNotes,
} from "../args";
import { createContext, getTimezone } from "../context";
import { CliError, UsageError } from "../errors";
import { writeJson } from "../format";
import { buildPropertyMap } from "../properties";
import {
  createResolver,
  resolveAssignee,
  resolveBoard,
  resolveDefaultBoard,
  resolveLabelOnBoard,
  resolveStageOnBoard,
} from "../resolve";

export const help = `Usage: taskboard add "title" [options]

Create a task and print its identifier.

Options:
  --board KEY            Board key (defaults to the default board)
  --stage NAME           Stage name (defaults to the board's first stage)
  --priority LEVEL       low, normal or high
  --assignee NAME        Person by username, @username, id or me (the token's owner); none or unassigned leaves it open
  --due DATE             today, tomorrow, fri, Dec 28, YYYY-MM-DD or YYYY-MM-DDTHH:mm (optional time: 5pm, 17:30)
  --label NAME           Label name; repeat for several labels
  --depends-on KEY-N     Task this one waits for; repeat for several dependencies
  --prop NAME=VALUE      Set a custom property; repeat for several properties (empty clears)
  --parent KEY-N         Parent task identifier (creates a subtask)
  --notes TEXT           Task notes (markdown); @WEB-12 links another task
  --notes-file PATH      Read notes from a file
  --notes -              Read notes from stdin
  --json                 Output raw JSON
  --url <url>            Server URL (overrides TASKBOARD_URL and config)
  --token <token>        API token (overrides TASKBOARD_TOKEN and config)
  -h, --help             Show help`;

const addOptions = {
  ...commonOptions,
  board: { type: "string" },
  stage: { type: "string" },
  priority: { type: "string" },
  assignee: { type: "string" },
  due: { type: "string" },
  label: { type: "string", multiple: true },
  "depends-on": { type: "string", multiple: true },
  prop: { type: "string", multiple: true },
  parent: { type: "string" },
  notes: { type: "string" },
  "notes-file": { type: "string" },
} as const satisfies CliOptions;

export type AddArgs = {
  title: string;
  board?: string;
  stage?: string;
  priority?: "low" | "normal" | "high";
  assignee?: string;
  due?: ReturnType<typeof parseDueInput>;
  labels: string[];
  dependsOn: string[];
  props: PropFlag[];
  parent?: string;
  notes: ReturnType<typeof parseNotesInput>;
  flags: ReturnType<typeof commonFlags>;
};

export function parseAddArgs(args: string[]): AddArgs {
  const { values, positionals } = parseCli(args, addOptions);
  const flags = commonFlags(values);
  const title = positionals.join(" ").trim();
  if (!flags.help && !title) throw new UsageError('add requires a title, e.g. taskboard add "Fix login"');
  const priority = flagString(values, "priority");
  if (priority !== undefined && priority !== "low" && priority !== "normal" && priority !== "high") {
    throw new UsageError(`Invalid --priority "${priority}": choose low, normal or high`);
  }
  const dueRaw = flagString(values, "due");
  const labels = flagList(values, "label").map((label) => label.trim());
  if (labels.some((label) => label.length === 0)) {
    throw new UsageError("--label requires a non-empty label name");
  }
  const dependsOn = flagList(values, "depends-on").map((ref) => ref.trim());
  if (dependsOn.some((ref) => ref.length === 0)) {
    throw new UsageError("--depends-on requires a task identifier (KEY-N)");
  }
  return {
    title,
    board: flagString(values, "board"),
    stage: flagString(values, "stage"),
    priority,
    assignee: flagString(values, "assignee"),
    due: dueRaw !== undefined ? parseDueInput(dueRaw) : undefined,
    labels,
    dependsOn,
    props: parsePropFlags(values),
    parent: flagString(values, "parent"),
    notes: parseNotesInput(values),
    flags,
  };
}

export async function run(args: string[]): Promise<void> {
  const parsed = parseAddArgs(args);
  if (parsed.flags.help) return printHelp(help);
  const ctx = await createContext(parsed.flags);
  const resolver = createResolver(ctx.client);
  const board = parsed.board
    ? await resolveBoard(resolver, parsed.board)
    : parsed.parent
      ? await resolveBoard(resolver, (await ctx.client.tasks.get(parsed.parent)).boardId)
      : await resolveDefaultBoard(resolver);
  if (!board && (parsed.stage || parsed.labels.length > 0 || parsed.props.length > 0)) {
    throw new CliError("No boards exist yet.");
  }
  const stageId =
    parsed.stage && board ? (await resolveStageOnBoard(resolver, board, parsed.stage)).id : undefined;
  const labelIds: string[] = [];
  if (board) {
    for (const ref of parsed.labels) {
      const label = await resolveLabelOnBoard(resolver, board, ref);
      if (!labelIds.includes(label.id)) labelIds.push(label.id);
    }
  }
  const notes = await resolveNotes(parsed.notes);
  let dueAt: string | undefined;
  if (parsed.due) {
    const tz = dueNeedsTimezone(parsed.due) ? await getTimezone(ctx.client) : "";
    const value = dueValue(parsed.due, tz, ctx.now);
    if (value !== null) dueAt = value;
  }
  const input: NewTask = { title: parsed.title };
  if (board) input.boardId = board.id;
  if (board && parsed.props.length) {
    input.properties = buildPropertyMap(parsed.props, await ctx.client.properties.list(board.id));
  }
  if (stageId) input.stageId = stageId;
  if (parsed.priority) input.priority = parsed.priority;
  if (parsed.assignee !== undefined) {
    const assigneeId = await resolveAssignee(resolver, parsed.assignee, {
      allowNone: true,
      allowUnassigned: true,
    });
    if (assigneeId !== null && assigneeId !== "unassigned") input.assigneeId = assigneeId;
  }
  if (dueAt !== undefined) input.dueAt = dueAt;
  if (labelIds.length > 0) input.labelIds = labelIds;
  if (parsed.dependsOn.length > 0) input.dependsOn = parsed.dependsOn;
  if (parsed.parent) input.parentTaskId = parsed.parent;
  if (notes !== undefined) input.notes = notes;
  const task = await ctx.client.tasks.create(input);
  if (ctx.json) {
    writeJson(task);
    return;
  }
  process.stdout.write(`${task.identifier}\n`);
}
