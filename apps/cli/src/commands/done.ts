import type { CompleteResult } from "@taskboard/client";
import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard done KEY-N...

Mark one or more tasks as done (completes open subtasks too).

Options:
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   API token
  -h, --help        Show help`;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length === 0) throw new UsageError("done requires at least one task identifier");
  const ctx = await createContext(flags);
  const results: Array<{ identifier: string; completedIds: string[]; spawned: CompleteResult["spawned"] }> =
    [];
  for (const key of positionals) {
    const result = await ctx.client.tasks.complete(key, {});
    results.push({ identifier: key, ...result });
  }
  if (ctx.json) {
    writeJson(results);
    return;
  }
  for (const result of results) {
    const next = result.spawned?.identifier ? ` (next: ${result.spawned.identifier})` : "";
    process.stdout.write(`Completed ${result.identifier}${next}\n`);
  }
}
