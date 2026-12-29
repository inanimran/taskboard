import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard reopen KEY-N

Reopen a completed task.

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
  const key = positionals[0];
  if (!key) throw new UsageError("reopen requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("reopen takes one task identifier");
  const ctx = await createContext(flags);
  const reopened = await ctx.client.tasks.reopen(key, {});
  if (ctx.json) {
    writeJson(reopened);
    return;
  }
  process.stdout.write(`Reopened ${key}\n`);
}
