import type { Task, TaskQuery } from "@taskboard/client";
import { type CliOptions, commonFlags, commonOptions, flagString, parseCli, printHelp } from "../args";
import { createContext, getWorkspaceDisplay } from "../context";
import { UsageError } from "../errors";
import { addDays, dayKey, dueDisplay, renderTable, toneColor, writeJson } from "../format";
import {
  createResolver,
  resolveAssignee,
  resolveBoard,
  resolveLabelAnyBoard,
  resolveLabelOnBoard,
  resolveStageAnyBoard,
  resolveStageOnBoard,
  stageNameMap,
} from "../resolve";

export const help = `Usage: taskboard ls [options]

List tasks.

Options:
  --board KEY             Filter by board key
  --stage NAME            Filter by stage name
  --label NAME            Filter by label name
  --assignee NAME         Filter by username, id, me (the token's owner), none or unassigned
  --status open|done|all  Task status (default: open; all with --answered)
  --due overdue|today|week  Due date filter (your owner's time zone)
  --q TEXT                Search title and notes
  --needs-you             Only tasks with an open question waiting on the owner
  --answered              Only tasks where you asked a question, the owner replied since, and you have not commented after that reply
  --limit N               Maximum tasks to show (default: 50)
  --json                  Output raw JSON
  --url <url>             Server URL
  --token <token>         API token
  -h, --help              Show help`;

const lsOptions = {
  ...commonOptions,
  board: { type: "string" },
  stage: { type: "string" },
  label: { type: "string" },
  assignee: { type: "string" },
  status: { type: "string" },
  due: { type: "string" },
  q: { type: "string" },
  "needs-you": { type: "boolean" },
  answered: { type: "boolean" },
  limit: { type: "string" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, lsOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length > 0) throw new UsageError("ls takes no positional arguments");
  const answered = values.answered === true;
  const status = flagString(values, "status") ?? (answered ? "all" : "open");
  if (status !== "open" && status !== "done" && status !== "all") {
    throw new UsageError(`Invalid --status "${status}": choose open, done or all`);
  }
  const due = flagString(values, "due");
  if (due !== undefined && due !== "overdue" && due !== "today" && due !== "week") {
    throw new UsageError(`Invalid --due "${due}": choose overdue, today or week`);
  }
  const limitRaw = flagString(values, "limit");
  let limit = 50;
  if (limitRaw !== undefined) {
    if (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 500) {
      throw new UsageError(`Invalid --limit "${limitRaw}": use a number from 1 to 500`);
    }
    limit = Number(limitRaw);
  }
  const ctx = await createContext(flags);
  // A completed task is never overdue for display, which only lists open tasks anyway.
  if (status === "done" && due === "overdue") {
    const result: { tasks: Task[]; total: number } = { tasks: [], total: 0 };
    if (ctx.json) writeJson(result);
    else process.stdout.write("No tasks.\n");
    return;
  }
  const resolver = createResolver(ctx.client);
  let display: Awaited<ReturnType<typeof getWorkspaceDisplay>> | undefined;
  const getDisplay = async (): Promise<Awaited<ReturnType<typeof getWorkspaceDisplay>>> => {
    display ??= await getWorkspaceDisplay(ctx.client);
    return display;
  };
  const getTz = async (): Promise<string> => (await getDisplay()).timezone;
  const board = flagString(values, "board")
    ? await resolveBoard(resolver, flagString(values, "board") ?? "")
    : undefined;
  const stageRef = flagString(values, "stage");
  let stageId: string | undefined;
  if (stageRef) {
    stageId = board
      ? (await resolveStageOnBoard(resolver, board, stageRef)).id
      : (await resolveStageAnyBoard(resolver, stageRef)).stage.id;
  }
  const labelRef = flagString(values, "label");
  let labelId: string | undefined;
  if (labelRef) {
    labelId = board
      ? (await resolveLabelOnBoard(resolver, board, labelRef)).id
      : (await resolveLabelAnyBoard(resolver, labelRef)).label.id;
  }
  const assigneeRef = flagString(values, "assignee");
  const filters: TaskQuery = { status };
  if (values["needs-you"] === true) filters.needsYou = true;
  if (answered) filters.answered = true;
  if (board) filters.boardId = board.id;
  if (stageId) filters.stageId = stageId;
  if (labelId) filters.labelId = labelId;
  if (assigneeRef !== undefined) {
    const assignee = await resolveAssignee(resolver, assigneeRef, {
      allowNone: true,
      allowUnassigned: true,
      allowDisabled: true,
    });
    filters.assigneeId = assignee === null ? "unassigned" : assignee;
  }
  const q = flagString(values, "q");
  if (q) filters.q = q;
  if (due) {
    const zone = await getTz();
    const today = dayKey(ctx.now, zone);
    if (due === "overdue") {
      // Timed tasks earlier today are overdue too; the server narrows by day, then we filter like the display.
      filters.dueTo = today;
    } else if (due === "today") {
      filters.dueFrom = today;
      filters.dueTo = today;
    } else {
      filters.dueFrom = today;
      filters.dueTo = addDays(today, 7);
    }
  }
  let result: { tasks: Task[]; total: number };
  if (due === "overdue") {
    const { timezone: zone, timeFormat } = await getDisplay();
    const all: Task[] = [];
    let offset = 0;
    let serverTotal = 0;
    for (;;) {
      const page = await ctx.client.tasks.list({ ...filters, limit: 500, offset });
      all.push(...page.tasks);
      serverTotal = page.total;
      offset += page.tasks.length;
      if (page.tasks.length === 0 || offset >= serverTotal) break;
    }
    const overdue = all.filter(
      (task) =>
        task.status !== "done" && dueDisplay(task.dueAt, ctx.now, zone, timeFormat).tone === "overdue",
    );
    result = { tasks: overdue.slice(0, limit), total: overdue.length };
  } else {
    result = await ctx.client.tasks.list({ ...filters, limit });
  }
  if (ctx.json) {
    writeJson(result);
    return;
  }
  if (result.tasks.length === 0) {
    process.stdout.write("No tasks.\n");
    return;
  }
  const { timezone: zone, timeFormat } = await getDisplay();
  const stageNames = await stageNameMap(resolver, result.tasks);
  const dueTones = result.tasks.map((task) => dueDisplay(task.dueAt, ctx.now, zone, timeFormat));
  const showAssignee = assigneeRef !== undefined || result.tasks.some((task) => Boolean(task.assignee));
  const priorityColumn = showAssignee ? 3 : 2;
  const dueColumn = showAssignee ? 4 : 3;
  const titleColumn = showAssignee ? 5 : 4;
  const rows = result.tasks.map((task, index) => {
    const openDeps = (task.dependsOn ?? []).filter((dep) => dep.status === "open");
    const waits = openDeps.length ? ` (waits for ${openDeps.map((dep) => dep.identifier).join(", ")})` : "";
    return [
      task.identifier,
      task.stageId ? (stageNames.get(task.stageId) ?? "-") : "-",
      ...(showAssignee ? [task.assignee ? task.assignee.username : "-"] : []),
      task.priority === "none" ? "-" : task.priority,
      dueTones[index]?.text ?? "-",
      `${task.title ?? "(untitled)"}${waits}`,
    ];
  });
  const headers = showAssignee
    ? ["ID", "STAGE", "ASSIGNEE", "PRIORITY", "DUE", "TITLE"]
    : ["ID", "STAGE", "PRIORITY", "DUE", "TITLE"];
  const table = renderTable(headers, rows, {
    maxWidth: ctx.width,
    flexColumn: titleColumn,
    colorHeader: ctx.colors.bold,
    colorCell: (row, column, value) => {
      const task = result.tasks[row];
      if (column === 0) return ctx.colors.cyan(value);
      if (column === priorityColumn) {
        if (task?.priority === "high") return ctx.colors.red(value);
        if (task?.priority === "normal") return ctx.colors.yellow(value);
        if (task?.priority === "low") return ctx.colors.dim(value);
        return ctx.colors.dim(value);
      }
      if (column === dueColumn) {
        const tone = dueTones[row]?.tone ?? "none";
        return toneColor(ctx.colors, tone)(value);
      }
      if (column === titleColumn && task?.status === "done") return ctx.colors.dim(value);
      return value;
    },
  });
  process.stdout.write(`${table}\n`);
  if (result.total > result.tasks.length) {
    process.stdout.write(
      `${ctx.colors.dim(`Showing ${result.tasks.length} of ${result.total} tasks (use --limit to see more).`)}\n`,
    );
  }
}
