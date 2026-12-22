import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { renderTable, writeJson } from "../format";

export const help = `Usage: taskboard boards [options]

List boards with key, name, open task count and markers (default, starred).

Options:
  --json            Output raw JSON
  --url <url>       Server URL (overrides TASKBOARD_URL and config)
  --token <token>   API token (overrides TASKBOARD_TOKEN and config)
  -h, --help        Show help`;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length > 0) throw new UsageError("boards takes no arguments");
  const ctx = await createContext(flags);
  const boards = await ctx.client.boards.list();
  if (ctx.json) return writeJson(boards);
  if (boards.length === 0) {
    process.stdout.write("No boards.\n");
    return;
  }
  const rows = boards.map((board) => [
    board.key,
    board.name,
    String(board.openCount),
    [board.isDefault ? "default" : "", board.starred ? "starred" : ""].filter(Boolean).join(", "),
  ]);
  const table = renderTable(["KEY", "NAME", "OPEN", "FLAGS"], rows, {
    maxWidth: ctx.width,
    flexColumn: 1,
    colorHeader: ctx.colors.bold,
    colorCell: (_row, column, value) => {
      if (column === 0) return ctx.colors.cyan(value);
      if (column === 3) return ctx.colors.dim(value);
      return value;
    },
  });
  process.stdout.write(`${table}\n`);
}
