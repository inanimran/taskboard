import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard prompt KEY-N

Print a ready-to-paste prompt for any agent to work on the task (same text as Copy for agent).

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
  if (!key) throw new UsageError("prompt requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("prompt takes one task identifier");
  const ctx = await createContext(flags);
  const { prompt } = await ctx.client.tasks.agentPrompt(key);
  if (ctx.json) {
    writeJson({ prompt });
    return;
  }
  process.stdout.write(prompt);
}
