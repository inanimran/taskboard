import type { HomeTaskGroups } from "@taskboard/client";
import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext, loadDisplay } from "../context";
import { UsageError } from "../errors";
import { dueDisplay, toneColor, writeJson } from "../format";

export const help = `Usage: taskboard home

Show overdue, today and upcoming (next 7 days) tasks across boards.

Options:
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length > 0) throw new UsageError("home takes no positional arguments");
  const ctx = await createContext(flags);
  if (ctx.json) {
    writeJson(await ctx.client.home.get());
    return;
  }
  const [groups, { timezone: tz, timeFormat }] = await Promise.all([
    ctx.client.home.get(),
    loadDisplay(ctx.server),
  ]);
  const lines: string[] = [];
  const section = (title: string, tasks: HomeTaskGroups["overdue"]): void => {
    lines.push(`${ctx.colors.bold(title)} (${tasks.length})`);
    if (tasks.length === 0) {
      lines.push(`  ${ctx.colors.dim("(none)")}`);
      return;
    }
    for (const task of tasks) {
      const due = dueDisplay(task.dueAt, ctx.now, tz, timeFormat);
      const dueText = toneColor(ctx.colors, due.tone)(due.text);
      const parent = task.parentTitle ? ` ${ctx.colors.dim(`↳ ${task.parentTitle}`)}` : "";
      lines.push(
        `  ${ctx.colors.cyan(task.identifier)}  ${task.title ?? "(untitled)"}  ${dueText}  ${ctx.colors.dim(`[${task.boardName}]`)}${parent}`,
      );
    }
  };
  section("Overdue", groups.overdue);
  lines.push("");
  section("Today", groups.today);
  lines.push("");
  section("Upcoming", groups.upcoming);
  const extras: string[] = [];
  if (groups.counts.noDate) extras.push(`${groups.counts.noDate} no date`);
  if (groups.counts.doneToday) extras.push(`${groups.counts.doneToday} done today`);
  if (extras.length) {
    lines.push("");
    lines.push(ctx.colors.dim(`Also: ${extras.join(", ")}`));
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}
