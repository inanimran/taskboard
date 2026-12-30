import { type CliOptions, commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { confirm } from "../confirm";
import { createContext } from "../context";
import { CliError, UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard rm KEY-N [options]

Delete a task (asks for confirmation on a TTY unless --yes).

Options:
  --yes, -y         Skip confirmation
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

const rmOptions = {
  ...commonOptions,
  yes: { type: "boolean", short: "y" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, rmOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const key = positionals[0];
  if (!key) throw new UsageError("rm requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("rm takes one task identifier");
  const ctx = await createContext(flags);
  const task = await ctx.client.tasks.get(key);
  if (!values.yes) {
    if (!process.stdin.isTTY) {
      throw new CliError("Refusing to delete without --yes when stdin is not a TTY");
    }
    const title = task.title ? ` "${task.title}"` : "";
    const ok = await confirm(`Delete ${task.identifier}${title}?`);
    if (!ok) {
      process.stdout.write("Cancelled.\n");
      return;
    }
  }
  await ctx.client.tasks.delete(task.identifier);
  if (ctx.json) {
    writeJson({ deleted: task.identifier });
    return;
  }
  process.stdout.write(`Deleted ${task.identifier}\n`);
}
