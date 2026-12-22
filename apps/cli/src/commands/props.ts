import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { renderTable, writeJson } from "../format";
import { createResolver, resolveBoard } from "../resolve";

export const help = `Usage: taskboard props <board>

List a board's custom properties (name, type, options, list visibility).

Options:
  --json            Output raw JSON
  --url <url>       Server URL (overrides TASKBOARD_URL and config)
  --token <token>   API token (overrides TASKBOARD_TOKEN and config)
  -h, --help        Show help`;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const boardRef = positionals[0];
  if (!boardRef) throw new UsageError("props requires a board key or name");
  if (positionals.length > 1) throw new UsageError("props takes one board key or name");
  const ctx = await createContext(flags);
  const resolver = createResolver(ctx.client);
  const board = await resolveBoard(resolver, boardRef);
  const properties = await ctx.client.properties.list(board.id);
  if (ctx.json) {
    writeJson(properties);
    return;
  }
  if (properties.length === 0) {
    process.stdout.write("No properties.\n");
    return;
  }
  const rows = properties.map((property) => [
    property.name,
    property.type,
    property.options.length ? property.options.map((option) => option.name).join(", ") : "-",
    property.showInList ? "yes" : "no",
  ]);
  const table = renderTable(["NAME", "TYPE", "OPTIONS", "LIST"], rows, {
    maxWidth: ctx.width,
    flexColumn: 2,
    colorHeader: ctx.colors.bold,
    colorCell: (_row, column, value) => {
      if (column === 0) return ctx.colors.cyan(value);
      if (column === 1) return ctx.colors.dim(value);
      return value;
    },
  });
  process.stdout.write(`${table}\n`);
}
