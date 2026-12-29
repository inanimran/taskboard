import { type CliOptions, commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { renderTable, writeJson } from "../format";

export const help = `Usage: taskboard users [options]

List people who can be assigned tasks.

Options:
  --all             Include turned-off people
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

const usersOptions = {
  ...commonOptions,
  all: { type: "boolean" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, usersOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length > 0) throw new UsageError("users takes no positional arguments");
  const ctx = await createContext(flags);
  const all = await ctx.client.members.list();
  const users = values.all === true ? all : all.filter((user) => !user.disabled);
  if (ctx.json) {
    writeJson(users);
    return;
  }
  if (users.length === 0) {
    process.stdout.write("No people.\n");
    return;
  }
  const rows = users.map((user) => [user.username, user.disabled ? "disabled" : "active"]);
  const table = renderTable(["USERNAME", "STATUS"], rows, {
    maxWidth: ctx.width,
    colorHeader: ctx.colors.bold,
    colorCell: (_row, column, value) => {
      if (column === 0) return ctx.colors.cyan(value);
      if (value === "disabled") return ctx.colors.dim(value);
      return value;
    },
  });
  process.stdout.write(`${table}\n`);
}
